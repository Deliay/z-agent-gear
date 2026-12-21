import { CloudHost } from '../../models/cloud-host.js';
import { User } from '../../models/user.js';
import { iso, type CloudStorageRuntime, type CloudStoragePresenterLike, type Doc } from './shared.js';

export class StoragePresenter implements CloudStoragePresenterLike {
  constructor(private readonly _rt: CloudStorageRuntime) {}

  private mapArchive(value: unknown): Doc | null {
    if (!value || typeof value !== 'object') return null;
    const archive = value as Doc;
    if (!archive.archiveId) return null;
    return {
      id: String(archive.archiveId),
      fileName: String(archive.fileName ?? ''),
      status: archive.status,
      cloudHostId: archive.cloudHostId ? String(archive.cloudHostId) : null,
      cloudHostName: archive.cloudHostName ?? null,
      usageBytes: archive.usageBytes ?? null,
      startedAt: iso(archive.startedAt),
      finishedAt: iso(archive.finishedAt),
      failureReason: archive.failureReason ?? null,
      sourcePvcReleased:
        typeof archive.sourcePvcReleased === 'boolean' ? archive.sourcePvcReleased : null,
    };
  }

  private mapRestore(value: unknown): Doc | null {
    if (!value || typeof value !== 'object') return null;
    const restore = value as Doc;
    if (!restore.operationId) return null;
    return {
      id: String(restore.operationId),
      status: restore.status,
      startedAt: iso(restore.startedAt),
      finishedAt: iso(restore.finishedAt),
      failureReason: restore.failureReason ?? null,
    };
  }

  private mapStorage(doc: Doc): Doc {
    return {
      id: String(doc._id),
      name: String(doc.name ?? ''),
      sizeGi: Number(doc.sizeGi ?? 0),
      status: doc.status,
      usageBytes:
        doc.usageBytes === null || doc.usageBytes === undefined
          ? doc.status === 'IDLE'
            ? 0
            : null
          : doc.usageBytes,
      usageUpdatedAt: iso(doc.usageUpdatedAt),
      createdById: doc.createdBy ? String(doc.createdBy) : null,
      createdAt: iso(doc.createdAt) ?? new Date(0).toISOString(),
      attachedCloudHostId: doc.attachedCloudHostId ? String(doc.attachedCloudHostId) : null,
      attachedAt: iso(doc.attachedAt),
      currentArchive: this.mapArchive(doc.currentArchive),
      currentRestore: this.mapRestore(doc.currentRestore),
      forkedFromStorageId: doc.forkedFromStorageId ? String(doc.forkedFromStorageId) : null,
      failureReason: doc.failureReason ?? null,
      destroyedAt: iso(doc.destroyedAt),
      billingRate: doc.billingRate ?? 'FULL',
      resourceWorkspaceId: doc.resourceWorkspaceId ? String(doc.resourceWorkspaceId) : null,
      _raw: doc,
    };
  }

  async present(doc: Doc): Promise<Doc> {
    const [view] = await this.presentMany([doc]);
    return view!;
  }

  async presentMany(docs: Doc[]): Promise<Doc[]> {
    if (docs.length === 0) return [];
    const hostIds = Array.from(
      new Set(
        docs
          .map((doc) => (doc.attachedCloudHostId ? String(doc.attachedCloudHostId) : ''))
          .filter(Boolean),
      ),
    );
    const creatorIds = Array.from(
      new Set(
        docs.map((doc) => (doc.createdBy ? String(doc.createdBy) : '')).filter(Boolean),
      ),
    );
    const [hosts, creators] = await Promise.all([
      hostIds.length
        ? (CloudHost.find({ _id: { $in: hostIds } })
            .select('name')
            .lean() as unknown as Promise<Doc[]>)
        : Promise.resolve([] as Doc[]),
      creatorIds.length
        ? (User.find({ _id: { $in: creatorIds } })
            .select('name username')
            .lean() as unknown as Promise<Doc[]>)
        : Promise.resolve([] as Doc[]),
    ]);
    const hostNames = new Map(hosts.map((host) => [String(host._id), String(host.name ?? '')]));
    const creatorNames = new Map(
      creators.map((user) => [
        String(user._id),
        String(user.name ?? user.username ?? user._id),
      ]),
    );
    return docs.map((doc) => {
      const view = this.mapStorage(doc);
      const createdById = view.createdById ? String(view.createdById) : null;
      return {
        ...view,
        createdBy: createdById
          ? { id: createdById, name: creatorNames.get(createdById) ?? createdById }
          : { id: '', name: '' },
        attachedCloudHostName: view.attachedCloudHostId
          ? (hostNames.get(String(view.attachedCloudHostId)) ?? null)
          : null,
      };
    });
  }
}
