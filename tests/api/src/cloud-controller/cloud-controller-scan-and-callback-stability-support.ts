import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  STORAGE_ENABLED,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  createFrontUser,
  personalGlobalWorkspaceId,
  seedCloudStorage,
  postCloudController,
  deleteCloudControllerContainer,
  postAgentInternal,
  uniqueSuffix,
  type FrontUser,
} from '../agent-api/cloud-container-lifecycle-reliability-support.js';

export {
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  STORAGE_ENABLED,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  createFrontUser,
  personalGlobalWorkspaceId,
  seedCloudStorage,
  postCloudController,
  deleteCloudControllerContainer,
  postAgentInternal,
  uniqueSuffix,
};
export type { FrontUser };

export interface SeedInspectionContainerInput {
  _id?: string;
  name?: string;
  namespace?: string;
  purpose?: string;
  image?: string;
  status?: string;
  hostId?: string | null;
  hostName?: string | null;
  exitReason?: string | null;
  tokenHash?: string | null;
  connectedAt?: Date | null;
  exitedAt?: Date | null;
  storageId?: string | null;
  storagePvcName?: string | null;
  storageSizeGi?: number | null;
  storageWorkspaceId?: string | null;
  storageArchiveStatus?: string | null;
  storageArchiveId?: string | null;
  storageArchiveFileName?: string | null;
  storageArchiveUsageBytes?: number | null;
  storageArchiveStartedAt?: Date | null;
  storageArchiveFinishedAt?: Date | null;
  storageArchiveFailure?: string | null;
  storageArchiveSkipped?: boolean | null;
  storageArchiveCallbackDeliveredAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
  [key: string]: unknown;
}

/**
 * 直插 `cloudcontainers` 完整字段夹具（API spec §3 F2）。
 */
export async function seedInspectionContainer(
  db: mongoose.mongo.Db,
  overrides: SeedInspectionContainerInput = {},
): Promise<string> {
  const _id = overrides._id ? oid(overrides._id) : new mongoose.Types.ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    name: overrides.name ?? `scs-container-${_id.toString().slice(-8)}-${uniqueSuffix()}`,
    namespace: overrides.namespace ?? 'zag-cloud',
    purpose: overrides.purpose ?? 'idle',
    image: overrides.image ?? 'worker:test',
    status: overrides.status ?? 'exited',
    hostId: overrides.hostId ?? null,
    hostName: overrides.hostName ?? null,
    exitReason: overrides.exitReason ?? null,
    tokenHash: overrides.tokenHash ?? null,
    connectedAt: overrides.connectedAt ?? null,
    exitedAt: overrides.exitedAt ?? null,
    storageId: overrides.storageId ?? null,
    storagePvcName: overrides.storagePvcName ?? null,
    storageSizeGi: overrides.storageSizeGi ?? null,
    storageWorkspaceId: overrides.storageWorkspaceId ?? null,
    storageArchiveStatus: overrides.storageArchiveStatus ?? null,
    storageArchiveId: overrides.storageArchiveId ?? null,
    storageArchiveFileName: overrides.storageArchiveFileName ?? null,
    storageArchiveUsageBytes: overrides.storageArchiveUsageBytes ?? null,
    storageArchiveStartedAt: overrides.storageArchiveStartedAt ?? null,
    storageArchiveFinishedAt: overrides.storageArchiveFinishedAt ?? null,
    storageArchiveFailure: overrides.storageArchiveFailure ?? null,
    storageArchiveSkipped: overrides.storageArchiveSkipped ?? null,
    storageArchiveCallbackDeliveredAt:
      overrides.storageArchiveCallbackDeliveredAt !== undefined
        ? overrides.storageArchiveCallbackDeliveredAt
        : null,
    billingAccountId: null,
    billingStartedAt: null,
    harnessTypes: overrides.harnessTypes ?? [],
    createdAt: overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt: overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  };
  await db.collection('cloudcontainers').insertOne(doc as never);
  return _id.toString();
}

export async function readContainer(
  db: mongoose.mongo.Db,
  id: string,
): Promise<Record<string, any> | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  return db.collection('cloudcontainers').findOne({ _id: oid(id) });
}

export async function readStorage(
  db: mongoose.mongo.Db,
  id: string,
): Promise<Record<string, any> | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  return db.collection('cloudstorages').findOne({ _id: oid(id) });
}

export async function cleanupInspectionFixtures(
  db: mongoose.mongo.Db,
  ids: { containerIds?: string[]; storageIds?: string[] },
): Promise<void> {
  const containerOids = (ids.containerIds ?? [])
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => oid(id));
  const storageOids = (ids.storageIds ?? [])
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => oid(id));
  if (containerOids.length > 0) {
    await db.collection('cloudcontainers').deleteMany({ _id: { $in: containerOids } });
  }
  if (storageOids.length > 0) {
    await db.collection('cloudstorages').deleteMany({ _id: { $in: storageOids } });
  }
}
