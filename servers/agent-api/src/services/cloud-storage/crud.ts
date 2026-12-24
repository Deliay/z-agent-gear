import mongoose from 'mongoose';
import { CloudStorage } from '../../models/cloud-storage.js';
import { CloudContainer } from '../../models/cloud-container.js';
import {
  archivePath,
  assertStorageName,
  assertStorageSize,
  assertWorkspaceWritable,
  buildArchiveFileName,
  CloudControllerRequestError,
  InsufficientBalanceError,
  quoteCents,
  str,
  type ArchiveStatusWire as _ArchiveStatusWire,
  type AttachStorageInput,
  type CloudStorageRuntime,
  type Doc,
} from './shared.js';

export class StorageCrudManager {
  constructor(private readonly rt: CloudStorageRuntime) {}

  async create(
    userId: string,
    input: { name: string; sizeGi: number },
  ): Promise<Doc> {
    this.rt.assertEnabled();
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    const name = assertStorageName(input.name);
    const sizeGi = assertStorageSize(input.sizeGi);
    const nameKey = name.toLocaleLowerCase();

    const existing = (await CloudStorage.findOne({
      resourceWorkspaceId: context.id,
      nameKey,
      destroyedAt: null,
    })
      .select('_id')
      .lean()) as Doc | null;
    if (existing) throw new Error('storage name already exists');

    const account = await this.rt.resolveAccount(context.tenantId);
    await this.rt.assertCanAfford(account, sizeGi);

    const storageId = new mongoose.Types.ObjectId();
    const pvcName = `zag-storage-${String(storageId)}`;
    try {
      await CloudStorage.create({
        _id: storageId,
        name,
        nameKey,
        sizeGi,
        status: 'CREATING',
        tenantId: context.tenantId,
        resourceWorkspaceId: context.id,
        createdBy: userId,
        pvcName,
        storageClass: null,
        billingAccountId: account.id,
        billingRate: 'FULL',
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw new Error('storage name already exists');
      }
      throw err;
    }

    let doc: Doc | null = null;
    try {
      const created = await this.rt.controllerClient.createStorage({
        storageId: String(storageId),
        tenantId: context.tenantId,
        workspaceId: context.id,
        sizeGi,
      });
      const updated = (await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: 'CREATING' },
        {
          $set: {
            status: 'IDLE',
            pvcName: created.pvcName || pvcName,
            billingStartedAt: new Date(),
            billingRate: 'FULL',
            billingAccountId: account.id,
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      doc = updated ?? ((await CloudStorage.findById(storageId).lean()) as Doc | null);
      if (!doc) throw new Error('storage not found');
    } catch (err) {
      const failureReason = err instanceof Error ? err.message : String(err);
      await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: 'CREATING' },
        {
          $set: {
            status: 'CREATE_FAILED',
            failureReason,
            destroyedAt: new Date(),
          },
        },
      ).catch(() => undefined);
      const cleanup = this.rt.controllerClient.deleteStorage?.(String(storageId));
      if (cleanup) {
        await cleanup.catch((cleanupErr) => {
          this.rt.logger.warn(
            { event: 'storage_create_cleanup_failed', storageId: String(storageId), err: cleanupErr },
            'cloud storage create cleanup failed',
          );
        });
      }
      this.rt.logger.warn(
        { event: 'storage_create_failed', storageId: String(storageId), err },
        'cloud storage create failed',
      );
      if (err instanceof InsufficientBalanceError) throw new Error('insufficient balance');
      throw new Error('control plane unavailable');
    }
    if (!doc) throw new Error('storage not found');
    this.rt.logger.info(
      { event: 'storage_created', storageId: String(storageId), sizeGi },
      'cloud storage created',
    );
    return this.rt.presenter.present(doc);
  }

  async list(
    options: { onlyAttachable?: boolean; includeDestroyed?: boolean } = {},
  ): Promise<Doc[]> {
    const filter: Record<string, unknown> = {};
    if (!options.includeDestroyed) filter.destroyedAt = null;
    if (options.onlyAttachable) filter.status = { $in: ['IDLE', 'ARCHIVED'] };
    const docs = (await CloudStorage.find(filter).sort({ createdAt: -1 }).lean()) as Doc[];
    return this.rt.presenter.presentMany(docs);
  }

  async get(id: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = (await CloudStorage.findOne({ _id: id }).lean()) as Doc | null;
    return doc ? this.rt.presenter.present(doc) : null;
  }

  async getSummary(storageId: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const doc = (await CloudStorage.findOne({ _id: storageId })
      .select('name sizeGi status usageBytes currentArchive')
      .lean()) as Doc | null;
    if (!doc) return null;
    return {
      id: String(doc._id),
      name: String(doc.name),
      sizeGi: Number(doc.sizeGi),
      status: doc.status,
      usageBytes: doc.usageBytes ?? null,
      currentArchive: doc.currentArchive ?? null,
    };
  }

  async getSummariesByIds(
    storageIds: string[],
  ): Promise<Map<string, { summary: Doc; hasCurrentArchive: boolean }>> {
    const validIds = [
      ...new Set(storageIds.filter((id) => typeof id === 'string' && mongoose.isValidObjectId(id))),
    ];
    if (validIds.length === 0) return new Map();
    const docs = (await CloudStorage.find({
      _id: { $in: validIds.map((id) => new mongoose.Types.ObjectId(id)) },
    })
      .select('name sizeGi status usageBytes currentArchive')
      .lean()) as Doc[];
    const result = new Map<string, { summary: Doc; hasCurrentArchive: boolean }>();
    for (const doc of docs) {
      const id = String(doc._id);
      result.set(id, {
        summary: {
          id,
          name: String(doc.name),
          sizeGi: Number(doc.sizeGi),
          status: doc.status,
          usageBytes: doc.usageBytes ?? null,
        },
        hasCurrentArchive: Boolean(doc.currentArchive),
      });
    }
    return result;
  }

  async destroy(id: string, userId: string): Promise<Doc> {
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({ _id: id }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    if (String(doc.createdBy) !== userId && context.role !== 'admin') {
      throw new Error('not allowed to destroy storage');
    }

    const status = String(doc.status);
    const currentArchive = doc.currentArchive as Doc | null;
    const currentRestore = doc.currentRestore as Doc | null;
    const archivingFailed =
      status === 'ARCHIVING' && String(currentArchive?.status ?? '') === 'FAILED';
    const restoringFailed =
      status === 'RESTORING' && String(currentRestore?.status ?? '') === 'FAILED';
    if (status === 'ATTACHED') throw new Error('storage is attached');
    if (status === 'ARCHIVING' && !archivingFailed) throw new Error('storage is archiving');
    if (status === 'RESTORING' && !restoringFailed) throw new Error('storage is restoring');
    if (!['IDLE', 'ARCHIVED'].includes(status) && !archivingFailed && !restoringFailed) {
      throw new Error('storage is not destroyable');
    }

    const filter: Record<string, unknown> = archivingFailed
      ? { _id: id, status: 'ARCHIVING', 'currentArchive.status': 'FAILED' }
      : restoringFailed
        ? { _id: id, status: 'RESTORING', 'currentRestore.status': 'FAILED' }
        : { _id: id, status };
    const moved = (await CloudStorage.findOneAndUpdate(
      filter,
      { $set: { status: 'DESTROYING' } },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!moved) throw new Error('storage is not destroyable');

    try {
      await this.rt.controllerClient.cleanupStorage(id, {
        workspaceId: String(doc.resourceWorkspaceId),
        deleteArchive: true,
      });
    } catch (err) {
      await CloudStorage.updateOne(
        { _id: id, status: 'DESTROYING' },
        { $set: { status } },
      ).catch(() => undefined);
      if (err instanceof CloudControllerRequestError && err.code === 'ARCHIVE_RUNNING') {
        throw new Error('storage is archiving');
      }
      throw new Error('control plane unavailable');
    }

    const destroyed = (await CloudStorage.findOneAndUpdate(
      { _id: id, status: 'DESTROYING' },
      {
        $set: {
          status: 'DESTROYED',
          destroyedAt: new Date(),
          destroyReason: 'user request',
          attachedCloudHostId: null,
          attachedControllerId: null,
          attachedBy: null,
          attachedAt: null,
          attachFromStatus: null,
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    const current =
      destroyed ?? ((await CloudStorage.findById(id).lean()) as Doc | null);
    if (!current) throw new Error('storage not found');
    this.rt.logger.info({ event: 'storage_destroyed', storageId: id }, 'cloud storage destroyed');
    return this.rt.presenter.present(current);
  }

  async retryArchive(id: string, userId: string): Promise<Doc> {
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({ _id: id }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    if (String(doc.createdBy) !== userId && context.role !== 'admin') {
      throw new Error('not allowed to destroy storage');
    }
    const archive = doc.currentArchive as Doc | null;
    if (
      String(doc.status) !== 'ARCHIVING' ||
      !archive ||
      String(archive.status) !== 'FAILED'
    ) {
      throw new Error('no archive to retry');
    }

    const storageLevel = !archive.containerId;
    const containerId = str(archive.containerId);
    if (!storageLevel && !containerId) throw new Error('no archive to retry');

    const operationId = new mongoose.Types.ObjectId().toString();
    const archiveId = new mongoose.Types.ObjectId().toString();
    const cloudHostName = storageLevel ? null : (str(archive.cloudHostName) ?? 'cloud-host');
    const fileName = buildArchiveFileName(storageLevel ? String(doc.name) : cloudHostName!);
    const workspaceId = String(doc.resourceWorkspaceId);
    const tenantId = doc.tenantId ? String(doc.tenantId) : null;
    const path = archivePath(workspaceId, id, fileName);
    try {
      if (storageLevel) {
        await this.rt.controllerClient.archiveStorageOperation(id, {
          operationId,
          archiveId,
          fileName,
          workspaceId,
          tenantId,
        });
      } else {
        await this.rt.controllerClient.triggerArchive(containerId!, { archiveId, fileName });
      }
    } catch (err) {
      if (err instanceof CloudControllerRequestError) {
        if (err.code === 'ARCHIVE_RUNNING' || err.code === 'OPERATION_RUNNING') {
          throw new Error('storage is archiving');
        }
        if (
          err.code === 'NO_STORAGE' ||
          err.code === 'NOT_FOUND' ||
          err.code === 'STORAGE_IN_USE'
        ) {
          throw new Error('no archive to retry');
        }
      }
      throw new Error('control plane unavailable');
    }

    const pending = {
      archiveId,
      containerId: storageLevel ? null : containerId,
      cloudHostId: storageLevel
        ? null
        : (doc.attachedCloudHostId ?? archive.cloudHostId ?? null),
      cloudHostName,
      fileName,
      path,
      status: 'PENDING' as const,
      usageBytes: null,
      startedAt: new Date(),
      finishedAt: null,
      failureReason: null,
      operationId: storageLevel ? operationId : null,
    };
    const updated = (await CloudStorage.findOneAndUpdate(
      { _id: id, status: 'ARCHIVING' },
      { $set: { currentArchive: pending } },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    const current =
      updated ?? ((await CloudStorage.findById(id).lean()) as Doc | null);
    if (!current) throw new Error('storage not found');
    this.rt.logger.info(
      { event: 'archive_retry', storageId: id, archiveId, operationId, storageLevel },
      'cloud storage archive retried',
    );
    return this.rt.presenter.present(current);
  }

  async refreshUsage(id: string): Promise<Doc> {
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({ _id: id }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    if (String(doc.status) !== 'ATTACHED') throw new Error('storage is not attached');

    let containerId = str(doc.lastContainerId);
    if (!containerId && doc.attachedCloudHostId) {
      const container = (await CloudContainer.findOne({
        hostId: String(doc.attachedCloudHostId),
      })
        .sort({ createdAt: -1 })
        .lean()) as Doc | null;
      containerId = container ? String(container._id) : null;
    }
    if (!containerId) throw new Error('storage is not attached');
    try {
      await this.rt.controllerClient.refreshUsage(id, { containerId });
    } catch (err) {
      if (err instanceof CloudControllerRequestError) {
        if (err.code === 'CONTAINER_NOT_ACTIVE' || err.code === 'NO_STORAGE') {
          throw new Error('storage is not attached');
        }
      }
      throw new Error('control plane unavailable');
    }
    this.rt.logger.info(
      { event: 'usage_refreshed', storageId: id, containerId },
      'cloud storage usage refresh requested',
    );
    return this.rt.presenter.present(doc);
  }

  async attachStorage(input: AttachStorageInput): Promise<{
    storage: Doc;
    fromStatus: 'IDLE' | 'ARCHIVED';
  }> {
    this.rt.assertEnabled();
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(input.storageId)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({
      _id: input.storageId,
      destroyedAt: null,
    }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    const status = String(doc.status);
    if (status !== 'IDLE' && status !== 'ARCHIVED') {
      throw new Error('storage is not attachable');
    }
    assertStorageSize(doc.sizeGi);

    const account = await this.rt.resolveAccount(context.tenantId);
    await this.rt.assertCanAfford(account, Number(doc.sizeGi));

    const fromStatus = status as 'IDLE' | 'ARCHIVED';
    const updated = (await CloudStorage.findOneAndUpdate(
      { _id: input.storageId, status: fromStatus, destroyedAt: null },
      {
        $set: {
          status: 'ATTACHING',
          attachedCloudHostId: input.cloudHostId,
          attachedControllerId: input.controllerId ?? null,
          attachedBy: input.userId,
          attachedAt: new Date(),
          attachFromStatus: fromStatus,
          billingRate: 'FULL',
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!updated) throw new Error('storage is not attachable');
    this.rt.logger.info(
      {
        event: 'storage_attached',
        storageId: input.storageId,
        cloudHostId: input.cloudHostId,
        fromStatus,
      },
      'cloud storage reserved for host',
    );
    return { storage: updated, fromStatus };
  }

  async markAttached(storageId: string, cloudHostId?: string | null): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const filter: Record<string, unknown> = { _id: storageId, status: 'ATTACHING' };
    if (cloudHostId) filter.attachedCloudHostId = cloudHostId;
    const updated = (await CloudStorage.findOneAndUpdate(
      filter,
      { $set: { status: 'ATTACHED', billingRate: 'FULL' } },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (updated) {
      this.rt.logger.info({ event: 'storage_attached_confirmed', storageId }, 'cloud storage attached');
      return updated;
    }
    return (await CloudStorage.findOne({ _id: storageId }).lean()) as Doc | null;
  }

  async releaseStorage(storageId: string, cloudHostId: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId) || !mongoose.isValidObjectId(cloudHostId)) return null;
    const doc = (await CloudStorage.findOne({
      _id: storageId,
      attachedCloudHostId: cloudHostId,
    }).lean()) as Doc | null;
    if (!doc) return null;
    const fromStatus = str(doc.attachFromStatus);
    if (fromStatus !== 'IDLE' && fromStatus !== 'ARCHIVED') return null;
    const updated = (await CloudStorage.findOneAndUpdate(
      {
        _id: storageId,
        status: String(doc.status),
        attachedCloudHostId: cloudHostId,
      } as never,
      {
        $set: {
          status: fromStatus,
          billingRate: fromStatus === 'ARCHIVED' ? 'HALF' : 'FULL',
          attachedCloudHostId: null,
          attachedControllerId: null,
          attachedBy: null,
          attachedAt: null,
          attachFromStatus: null,
        },
      } as never,
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (updated) {
      this.rt.logger.info(
        { event: 'storage_released', storageId, cloudHostId, status: fromStatus },
        'cloud storage released',
      );
    }
    return updated;
  }

  async detachToIdle(storageId: string, cloudHostId: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId) || !mongoose.isValidObjectId(cloudHostId)) return null;
    const updated = (await CloudStorage.findOneAndUpdate(
      { _id: storageId, status: 'ATTACHED', attachedCloudHostId: cloudHostId },
      {
        $set: {
          status: 'IDLE',
          billingRate: 'FULL',
          attachedCloudHostId: null,
          attachedControllerId: null,
          attachedBy: null,
          attachedAt: null,
          attachFromStatus: null,
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (updated) {
      this.rt.logger.info(
        { event: 'storage_detached_to_idle', storageId, cloudHostId },
        'cloud storage detached to idle (archive skipped)',
      );
      return this.rt.presenter.present(updated);
    }
    return (await CloudStorage.findById(storageId).lean()) as Doc | null;
  }

  async markArchiving(
    storageId: string,
    cloudHostId?: string | null,
    archiveId?: string | null,
  ): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const filter: Record<string, unknown> = { _id: storageId, status: 'ATTACHED' };
    if (cloudHostId) filter.attachedCloudHostId = cloudHostId;
    const updated = (await CloudStorage.findOneAndUpdate(
      filter,
      { $set: { status: 'ARCHIVING', billingRate: 'FULL' } },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    const current =
      updated ?? ((await CloudStorage.findOne({ _id: storageId }).lean()) as Doc | null);
    if (!current) return null;
    const previous = current.currentArchive as Doc | null;
    const previousId = previous?.archiveId ? String(previous.archiveId) : null;
    if (archiveId && previousId !== archiveId) {
      const placeholder = {
        archiveId,
        containerId: str(previous?.containerId),
        cloudHostId: current.attachedCloudHostId ?? previous?.cloudHostId ?? null,
        cloudHostName: str(previous?.cloudHostName),
        fileName: str(previous?.fileName) ?? '',
        path: str(previous?.path),
        status: 'PENDING',
        usageBytes: null,
        startedAt: new Date(),
        finishedAt: null,
        failureReason: null,
      };
      const withPlaceholder = (await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: 'ARCHIVING' },
        { $set: { currentArchive: placeholder } },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      if (withPlaceholder) return withPlaceholder;
    } else if (!archiveId && previous) {
      const cleared = (await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: 'ARCHIVING' },
        { $set: { currentArchive: null } },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      if (cleared) return cleared;
    }
    if (updated) {
      this.rt.logger.info({ event: 'archive_started', storageId }, 'cloud storage archiving');
    }
    return current;
  }

  async recordContainer(storageId: string, cloudHostId: string, containerId: string): Promise<void> {
    if (!mongoose.isValidObjectId(storageId)) return;
    await CloudStorage.updateOne(
      { _id: storageId, attachedCloudHostId: cloudHostId },
      { $set: { lastContainerId: containerId } },
    ).catch(() => undefined);
  }

  async archive(id: string, userId: string): Promise<Doc> {
    this.rt.assertEnabled();
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({ _id: id, destroyedAt: null }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    if (String(doc.status) !== 'IDLE') throw new Error('storage is not archivable');

    const previousArchive = (doc.currentArchive as Doc | null) ?? null;
    const operationId = new mongoose.Types.ObjectId().toString();
    const archiveId = new mongoose.Types.ObjectId().toString();
    const fileName = buildArchiveFileName(String(doc.name));
    const workspaceId = String(doc.resourceWorkspaceId);
    const tenantId = doc.tenantId ? String(doc.tenantId) : null;
    const path = archivePath(workspaceId, id, fileName);
    const startedAt = new Date();

    const moved = (await CloudStorage.findOneAndUpdate(
      { _id: id, status: 'IDLE', destroyedAt: null },
      {
        $set: {
          status: 'ARCHIVING',
          billingRate: 'FULL',
          currentArchive: {
            archiveId,
            containerId: null,
            cloudHostId: null,
            cloudHostName: null,
            fileName,
            path,
            status: 'PENDING',
            usageBytes: null,
            startedAt,
            finishedAt: null,
            failureReason: null,
            operationId,
          },
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!moved) throw new Error('storage is not archivable');

    try {
      await this.rt.controllerClient.archiveStorageOperation(id, {
        operationId,
        archiveId,
        fileName,
        workspaceId,
        tenantId,
      });
    } catch (err) {
      await CloudStorage.updateOne(
        { _id: id, status: 'ARCHIVING', 'currentArchive.operationId': operationId },
        { $set: { status: 'IDLE', currentArchive: previousArchive } },
      ).catch(() => undefined);
      if (err instanceof CloudControllerRequestError) {
        if (err.code === 'OPERATION_RUNNING' || err.code === 'ARCHIVE_RUNNING') {
          throw new Error('storage is archiving');
        }
        if (err.code === 'NO_STORAGE' || err.code === 'NOT_FOUND') {
          throw new Error('storage not found');
        }
      }
      throw new Error('control plane unavailable');
    }

    this.rt.logger.info(
      { event: 'storage_archive_requested', storageId: id, operationId, archiveId },
      'cloud storage archive requested',
    );
    return this.rt.presenter.present(moved);
  }

  async restoreToArchive(id: string, userId: string): Promise<Doc> {
    this.rt.assertEnabled();
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const doc = (await CloudStorage.findOne({ _id: id, destroyedAt: null }).lean()) as Doc | null;
    if (!doc) throw new Error('storage not found');
    if (String(doc.createdBy) !== userId && context.role !== 'admin') {
      throw new Error('not allowed to restore storage');
    }

    const status = String(doc.status);
    const archive = doc.currentArchive as Doc | null;
    const currentRestore = doc.currentRestore as Doc | null;
    const isRetry = status === 'RESTORING';
    const previousRestore = currentRestore;
    const operationId = new mongoose.Types.ObjectId().toString();
    const startedAt = new Date();

    let filter: Record<string, unknown>;
    if (status === 'RESTORING') {
      if (String(currentRestore?.status ?? '') !== 'FAILED') {
        if (
          currentRestore &&
          (String(currentRestore.status) === 'PENDING' ||
            String(currentRestore.status) === 'RUNNING')
        ) {
          throw new Error('storage is restoring');
        }
        throw new Error('storage is not restorable');
      }
      filter = { _id: id, status: 'RESTORING', 'currentRestore.status': 'FAILED' };
    } else if (status === 'IDLE') {
      if (!archive || String(archive.status) !== 'SUCCEEDED') {
        throw new Error('storage has no archive');
      }
      filter = { _id: id, status: 'IDLE', 'currentArchive.status': 'SUCCEEDED' };
    } else if (status === 'ATTACHING' || status === 'ATTACHED') {
      throw new Error('storage is not restorable');
    } else {
      throw new Error('storage is not restorable');
    }

    if (!archive || String(archive.status) !== 'SUCCEEDED' || !archive.path) {
      throw new Error('storage has no archive');
    }
    const workspaceId = String(doc.resourceWorkspaceId);
    const tenantId = doc.tenantId ? String(doc.tenantId) : null;
    const sizeGi = Number(doc.sizeGi);
    const storageClass = doc.storageClass ? String(doc.storageClass) : null;

    const moved = (await CloudStorage.findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'RESTORING',
          billingRate: 'FULL',
          currentRestore: {
            operationId,
            status: 'PENDING',
            startedAt,
            finishedAt: null,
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
    if (!moved) throw new Error('storage is not restorable');

    try {
      await this.rt.controllerClient.restoreStorageOperation(id, {
        operationId,
        workspaceId,
        tenantId,
        archivePath: String(archive.path),
        sizeGi,
        storageClass,
      });
    } catch (err) {
      const inProgress =
        err instanceof CloudControllerRequestError &&
        (err.code === 'OPERATION_RUNNING' || err.code === 'STORAGE_IN_USE');
      if (inProgress) {
        throw new Error('storage is restoring');
      }
      const failureReason =
        err instanceof CloudControllerRequestError && err.code === 'NOT_FOUND'
          ? 'storage has no archive'
          : 'control plane unavailable';
      if (isRetry && previousRestore) {
        await CloudStorage.updateOne(
          { _id: id, status: 'RESTORING', 'currentRestore.operationId': operationId },
          { $set: { currentRestore: previousRestore } },
        ).catch(() => undefined);
      } else {
        await CloudStorage.updateOne(
          { _id: id, status: 'RESTORING', 'currentRestore.operationId': operationId },
          {
            $set: {
              currentRestore: {
                operationId,
                status: 'FAILED',
                startedAt,
                finishedAt: new Date(),
                failureReason,
              },
            },
          },
        ).catch(() => undefined);
      }
      if (failureReason === 'storage has no archive') {
        throw new Error('storage has no archive');
      }
      throw new Error('control plane unavailable');
    }

    this.rt.logger.info(
      { event: 'storage_restore_requested', storageId: id, operationId },
      'cloud storage restore requested',
    );
    return this.rt.presenter.present(moved);
  }

  async fork(
    id: string,
    input: { name: string },
    userId: string,
  ): Promise<Doc> {
    this.rt.assertEnabled();
    const context = this.rt.requireContext();
    assertWorkspaceWritable(context);
    if (!mongoose.isValidObjectId(id)) throw new Error('storage not found');
    const source = (await CloudStorage.findOne({ _id: id, destroyedAt: null }).lean()) as Doc | null;
    if (!source) throw new Error('storage not found');
    const sourceStatus = String(source.status);
    const archive = source.currentArchive as Doc | null;
    if (
      (sourceStatus !== 'IDLE' && sourceStatus !== 'ARCHIVED') ||
      !archive ||
      String(archive.status) !== 'SUCCEEDED' ||
      !archive.path
    ) {
      throw new Error('storage is not forkable');
    }

    const name = assertStorageName(input.name);
    const nameKey = name.toLocaleLowerCase();
    const workspaceId = String(source.resourceWorkspaceId);
    const existing = (await CloudStorage.findOne({
      resourceWorkspaceId: workspaceId,
      nameKey,
      destroyedAt: null,
    })
      .select('_id')
      .lean()) as Doc | null;
    if (existing) throw new Error('storage name already exists');

    const sizeGi = Number(source.sizeGi);
    const account = await this.rt.resolveAccount(context.tenantId);
    await this.rt.assertCanAfford(account, sizeGi);

    const storageId = new mongoose.Types.ObjectId();
    const operationId = new mongoose.Types.ObjectId().toString();
    const pvcName = `zag-storage-${String(storageId)}`;
    const storageClass = source.storageClass ? String(source.storageClass) : null;
    const sourceId = new mongoose.Types.ObjectId(String(source._id));
    const restoreStartedAt = new Date();
    const archiveUsageBytes =
      typeof archive.usageBytes === 'number' ? archive.usageBytes : null;
    let createdDoc: Doc;
    try {
      const created = await CloudStorage.create({
        _id: storageId,
        name,
        nameKey,
        sizeGi,
        status: 'CREATING',
        tenantId: context.tenantId,
        resourceWorkspaceId: context.id,
        createdBy: userId,
        pvcName,
        storageClass,
        billingAccountId: account.id,
        billingRate: 'FULL',
        forkedFromStorageId: sourceId,
        usageBytes: archiveUsageBytes,
        usageUpdatedAt: archiveUsageBytes !== null ? new Date() : null,
        currentRestore: {
          operationId,
          status: 'PENDING',
          startedAt: restoreStartedAt,
          finishedAt: null,
          failureReason: null,
        },
      });
      const plain = created as unknown as { toObject?: () => Doc };
      createdDoc =
        typeof plain.toObject === 'function' ? plain.toObject() : (created as unknown as Doc);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw new Error('storage name already exists');
      }
      throw err;
    }

    try {
      await this.rt.controllerClient.restoreStorageOperation(String(storageId), {
        operationId,
        workspaceId,
        tenantId: context.tenantId,
        archivePath: String(archive.path),
        sizeGi,
        storageClass,
      });
    } catch (err) {
      const failureReason = err instanceof Error ? err.message : String(err);
      const failedAt = new Date();
      await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: 'CREATING' },
        {
          $set: {
            status: 'CREATE_FAILED',
            failureReason,
            destroyedAt: failedAt,
            currentRestore: {
              operationId,
              status: 'FAILED',
              startedAt: restoreStartedAt,
              finishedAt: failedAt,
              failureReason,
            },
          },
        },
      ).catch(() => undefined);
      await this.rt.controllerClient
        .deleteStorage(String(storageId))
        .catch((cleanupErr) => {
          this.rt.logger.warn(
            { event: 'storage_fork_cleanup_failed', storageId: String(storageId), err: cleanupErr },
            'cloud storage fork cleanup failed',
          );
        });
      if (err instanceof CloudControllerRequestError) {
        if (err.code === 'OPERATION_RUNNING' || err.code === 'STORAGE_IN_USE') {
          throw new Error('storage is restoring');
        }
        if (err.code === 'NOT_FOUND') throw new Error('storage is not forkable');
      }
      throw new Error('control plane unavailable');
    }

    this.rt.logger.info(
      { event: 'storage_forked', storageId: String(storageId), sourceStorageId: id, operationId },
      'cloud storage forked',
    );
    return this.rt.presenter.present(createdDoc);
  }
}
