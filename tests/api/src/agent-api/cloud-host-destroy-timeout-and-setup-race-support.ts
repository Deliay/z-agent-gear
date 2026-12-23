import mongoose from 'mongoose';
import {
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  AGENT_API_BASE,
  createFrontUser,
  fundFrontUser,
  personalGlobalWorkspaceId,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  uniqueSuffix,
  readIndexes as baseReadIndexes,
  postAgentInternal,
  createTeamWorkspaceFixture,
  type FrontUser,
  type GqlRawResult,
  type GqlErrorItem,
} from './cloud-host-list-query-performance-support.js';
import { seedControllerWithLegacyWorkspace } from './cloud-container-lifecycle-reliability-support.js';

export {
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  AGENT_API_BASE,
  createFrontUser,
  fundFrontUser,
  personalGlobalWorkspaceId,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  uniqueSuffix,
  postAgentInternal,
  createTeamWorkspaceFixture,
};
export type { FrontUser, GqlRawResult, GqlErrorItem };

export const HAS_HARNESS = process.env.HARNESS_ENABLED === 'true';

/** 连接共享 Mongo（幂等）；优先显式 MONGODB_URI。 */
export async function connectMongoIfNeeded(): Promise<mongoose.mongo.Db> {
  return getDb();
}

export async function readIndexes(
  db: mongoose.mongo.Db,
  collection: string,
): Promise<
  Array<{
    name?: string;
    key: Record<string, unknown>;
    unique?: boolean;
    partialFilterExpression?: Record<string, unknown>;
  }>
> {
  return baseReadIndexes(db, collection);
}

export async function readMigrationLedger(
  db: mongoose.mongo.Db,
  name: string,
): Promise<Record<string, unknown> | null> {
  return (await db.collection('migrations').findOne({ name })) as Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// cloud-controller internal REST helpers
// ---------------------------------------------------------------------------

function internalHeaders(token?: string): Record<string, string> {
  if (!token) throw new Error('CLOUD_CONTROLLER_INTERNAL_TOKEN is required');
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export async function createInternalContainer(
  baseUrl: string = CLOUD_CONTROLLER_URL,
  token: string | undefined = CLOUD_CONTROLLER_INTERNAL_TOKEN,
  body: Record<string, unknown> = { purpose: 'idle' },
): Promise<{ id: string; [key: string]: unknown }> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/internal/containers`, {
    method: 'POST',
    headers: internalHeaders(token),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`createInternalContainer failed: ${res.status} ${text}`);
  }
  return JSON.parse(text) as { id: string; [key: string]: unknown };
}

export async function deleteInternalContainer(
  baseUrl: string = CLOUD_CONTROLLER_URL,
  token: string | undefined = CLOUD_CONTROLLER_INTERNAL_TOKEN,
  containerId: string,
): Promise<Response> {
  return fetch(
    `${baseUrl.replace(/\/+$/, '')}/internal/containers/${encodeURIComponent(containerId)}`,
    {
      method: 'DELETE',
      headers: internalHeaders(token),
    },
  );
}

export async function listInternalContainers(
  baseUrl: string = CLOUD_CONTROLLER_URL,
  token: string | undefined = CLOUD_CONTROLLER_INTERNAL_TOKEN,
  query: { hostId?: string; userId?: string } = {},
): Promise<Response> {
  const params = new URLSearchParams();
  if (query.hostId) params.set('hostId', query.hostId);
  if (query.userId) params.set('userId', query.userId);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return fetch(`${baseUrl.replace(/\/+$/, '')}/internal/containers${suffix}`, {
    headers: {
      Authorization: `Bearer ${token ?? ''}`,
    },
  });
}

// ---------------------------------------------------------------------------
// Mongo fixtures
// ---------------------------------------------------------------------------

export interface HostFixture {
  hostId: string;
  controllerId: string;
  keyId: string;
  workspaceId: string;
  resourceWorkspaceId: string;
  cleanup: () => Promise<void>;
}

export async function seedHostFixture(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: {
    _id?: string;
    status?: 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED';
    containerId?: string | null;
    storageId?: string | null;
    readyAt?: Date | null;
    githubAccountId?: string | null;
    resourceWorkspaceId?: string;
    deletedAt?: Date | null;
    createDefaultSession?: boolean;
  } = {},
): Promise<HostFixture> {
  const workspace = await seedControllerWithLegacyWorkspace(db, user, {
    path: '/home/worker/workspace',
  });
  const hostId = overrides._id ?? new mongoose.Types.ObjectId().toString();
  const resourceWorkspaceId =
    overrides.resourceWorkspaceId ?? (await personalGlobalWorkspaceId(db, user.userId)).toString();
  // 多租户二期：controllers 挂 workspace-scope（workspaceId 为租户工作区/全局工作区），
  // 与 cloudhosts.resourceWorkspaceId 对齐；controllerworkspaces 仅作历史工作目录兼容行。
  await db
    .collection('controllers')
    .updateOne({ _id: oid(workspace.controllerId) }, { $set: { workspaceId: oid(resourceWorkspaceId) } });
  const status = overrides.status ?? 'RUNNING';
  const now = new Date();
  const readyAt =
    overrides.readyAt !== undefined
      ? overrides.readyAt
      : status === 'RUNNING' || status === 'STOPPING'
        ? now
        : null;
  await db.collection('cloudhosts').insertOne({
    _id: oid(hostId),
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    name: `chds-host-${hostId.slice(-6)}`,
    harnessKeys: ['opencode'],
    harnessTypes: ['OPENCODE'],
    status,
    controllerId: oid(workspace.controllerId),
    keyId: oid(workspace.keyId),
    workingDirectoryId: oid(workspace.workspaceId),
    workspaceId: oid(workspace.workspaceId),
    resourceWorkspaceId: oid(resourceWorkspaceId),
    containerId: overrides.containerId === undefined ? null : overrides.containerId,
    storageId:
      overrides.storageId !== undefined && overrides.storageId !== null
        ? oid(overrides.storageId)
        : null,
    defaultSessionId: null,
    githubAccountId:
      overrides.githubAccountId !== undefined && overrides.githubAccountId !== null
        ? oid(overrides.githubAccountId)
        : null,
    createDefaultSession: overrides.createDefaultSession ?? true,
    startedAt: now,
    readyAt,
    stoppedAt: null,
    failureReason: null,
    deletedAt: overrides.deletedAt ?? null,
    specId: null,
    specName: null,
    specCpu: null,
    specMemoryGi: null,
    specEphemeralStorageGi: null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return {
    hostId,
    controllerId: workspace.controllerId,
    keyId: workspace.keyId,
    workspaceId: workspace.workspaceId,
    resourceWorkspaceId,
    cleanup: async () => {
      await cleanupFixtures(db, {
        hostIds: [hostId],
        controllerIds: [workspace.controllerId],
        workspaceIds: [workspace.workspaceId],
      });
    },
  };
}

export interface SetupOperationFixture {
  opId: string;
  cleanup: () => Promise<void>;
}

export async function seedCloudSetupOperation(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<SetupOperationFixture> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    controllerId: oid(String(overrides.controllerId)),
    hostId: oid(String(overrides.hostId)),
    kind: overrides.kind ?? 'githubSetup',
    status: overrides.status ?? 'FAILED',
    workloadId:
      overrides.workloadId !== undefined && overrides.workloadId !== null
        ? oid(String(overrides.workloadId))
        : null,
    installParams: overrides.installParams ?? {},
    accountId:
      overrides.accountId !== undefined && overrides.accountId !== null
        ? oid(String(overrides.accountId))
        : null,
    repoFullName: overrides.repoFullName ?? null,
    targetPath: overrides.targetPath ?? null,
    setupWorkloadIds: overrides.setupWorkloadIds ?? [],
    steps: overrides.steps ?? [],
    batchId: overrides.batchId ?? null,
    containerId:
      overrides.containerId !== undefined && overrides.containerId !== null
        ? String(overrides.containerId)
        : null,
    sessionId:
      overrides.sessionId !== undefined && overrides.sessionId !== null
        ? oid(String(overrides.sessionId))
        : null,
    error: overrides.error ?? null,
    createdAt: overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt: overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  };
  await db.collection('cloud_host_setup_operations').insertOne(doc as never);
  return {
    opId: _id.toString(),
    cleanup: async () => {
      await cleanupFixtures(db, {
        operationIds: [_id.toString()],
        controllerIds: [String(overrides.controllerId)],
      });
    },
  };
}

export interface CloudStorageFixture {
  storageId: string;
  cleanup: () => Promise<void>;
}

export async function seedCloudStorageFixture(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<CloudStorageFixture> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const name = String(overrides.name ?? `chds-storage-${_id.toString().slice(-6)}`);
  const resourceWorkspaceId =
    overrides.resourceWorkspaceId !== undefined
      ? oid(String(overrides.resourceWorkspaceId))
      : await personalGlobalWorkspaceId(db, user.userId);
  const doc: Record<string, unknown> = {
    _id,
    name,
    nameKey: overrides.nameKey ?? name.toLowerCase(),
    sizeGi: overrides.sizeGi ?? 10,
    status: overrides.status ?? 'ATTACHED',
    tenantId: oid(user.tenantId),
    resourceWorkspaceId,
    createdBy: oid(user.userId),
    pvcName: overrides.pvcName ?? `zag-storage-${_id.toString()}`,
    storageClass: overrides.storageClass ?? null,
    attachedCloudHostId:
      overrides.attachedCloudHostId !== undefined && overrides.attachedCloudHostId !== null
        ? oid(String(overrides.attachedCloudHostId))
        : null,
    attachedControllerId:
      overrides.attachedControllerId !== undefined && overrides.attachedControllerId !== null
        ? oid(String(overrides.attachedControllerId))
        : null,
    attachedBy:
      overrides.attachedCloudHostId !== undefined && overrides.attachedCloudHostId !== null
        ? oid(user.userId)
        : null,
    attachedAt:
      overrides.attachedCloudHostId !== undefined && overrides.attachedCloudHostId !== null
        ? now
        : null,
    attachFromStatus:
      overrides.attachedCloudHostId !== undefined && overrides.attachedCloudHostId !== null
        ? 'IDLE'
        : null,
    lastContainerId: overrides.lastContainerId ?? null,
    usageBytes: overrides.usageBytes ?? null,
    usageUpdatedAt: overrides.usageUpdatedAt ?? null,
    currentArchive: overrides.currentArchive ?? null,
    currentRestore: overrides.currentRestore ?? null,
    forkedFromStorageId: overrides.forkedFromStorageId
      ? oid(String(overrides.forkedFromStorageId))
      : null,
    billingAccountId: overrides.billingAccountId ?? null,
    billingRate: overrides.billingRate ?? 'FULL',
    billingStartedAt: overrides.billingStartedAt ?? now,
    failureReason: overrides.failureReason ?? null,
    destroyReason: overrides.destroyReason ?? null,
    destroyedAt: overrides.destroyedAt ?? null,
    createdAt: overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt: overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  };
  await db.collection('cloudstorages').insertOne(doc as never);
  return {
    storageId: _id.toString(),
    cleanup: async () => {
      await cleanupFixtures(db, { storageIds: [_id.toString()] });
    },
  };
}

export interface CloudContainerFixture {
  containerId: string;
  cleanup: () => Promise<void>;
}

export async function seedCloudContainerFixture(
  db: mongoose.mongo.Db,
  overrides: Record<string, unknown> = {},
): Promise<CloudContainerFixture> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    name: overrides.name ?? `chds-container-${_id.toString().slice(-6)}`,
    namespace: overrides.namespace ?? 'zag-cloud',
    image: overrides.image ?? 'worker:test',
    purpose: overrides.purpose ?? 'harness',
    status: overrides.status ?? 'online',
    harnessTypes: overrides.harnessTypes ?? ['opencode'],
    hostId: overrides.hostId !== undefined ? String(overrides.hostId) : null,
    hostName: overrides.hostName ?? null,
    userId: overrides.userId !== undefined ? String(overrides.userId) : null,
    tenantId: overrides.tenantId !== undefined ? String(overrides.tenantId) : null,
    workspaceId: overrides.workspaceId !== undefined ? String(overrides.workspaceId) : null,
    refId: overrides.refId ?? null,
    controllerKeyId: overrides.controllerKeyId ?? null,
    containerApiKeyId: overrides.containerApiKeyId ?? null,
    agentGearVersion: overrides.agentGearVersion ?? null,
    agentGearMinVersion: overrides.agentGearMinVersion ?? null,
    expiresAt: overrides.expiresAt ?? null,
    tokenHash: null,
    exitReason: overrides.exitReason ?? null,
    connectedAt: overrides.connectedAt ?? null,
    exitedAt: overrides.exitedAt ?? null,
    workloadIds: overrides.workloadIds ?? [],
    workloadPlan: overrides.workloadPlan ?? [],
    mustFailure: overrides.mustFailure ?? false,
    billingAccountId: overrides.billingAccountId ?? null,
    billingStartedAt: overrides.billingStartedAt ?? null,
    currentWorkloadName: overrides.currentWorkloadName ?? null,
    installedWorkloads: overrides.installedWorkloads ?? [],
    specId: null,
    specName: null,
    specCpu: null,
    specMemoryGi: null,
    specEphemeralStorageGi: null,
    initTrigger: null,
    initCompletedAt: null,
    storageId: overrides.storageId ?? null,
    storagePvcName: overrides.storagePvcName ?? null,
    storageSizeGi: overrides.storageSizeGi ?? null,
    storageWorkspaceId: overrides.storageWorkspaceId ?? null,
    storageStorageClass: null,
    storageRestorePath: null,
    storageArchiveStatus: overrides.storageArchiveStatus ?? null,
    storageArchiveId: overrides.storageArchiveId ?? null,
    storageArchiveFileName: overrides.storageArchiveFileName ?? null,
    storageArchiveUsageBytes: overrides.storageArchiveUsageBytes ?? null,
    storageArchiveStartedAt: overrides.storageArchiveStartedAt ?? null,
    storageArchiveFinishedAt: overrides.storageArchiveFinishedAt ?? null,
    storageArchiveFailure: null,
    storageArchiveSkipped: overrides.storageArchiveSkipped ?? null,
    createdAt: overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt: overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  };
  await db.collection('cloudcontainers').insertOne(doc as never);
  return {
    containerId: _id.toString(),
    cleanup: async () => {
      await cleanupFixtures(db, { containerIds: [_id.toString()] });
    },
  };
}

export interface GithubAccountFixture {
  accountId: string;
  installationId: number;
  cleanup: () => Promise<void>;
}

export async function seedGithubAccountFixture(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  repos: Array<{ fullName: string }> = [{ fullName: 'owner/repo' }, { fullName: 'owner/repo2' }],
): Promise<GithubAccountFixture> {
  const accountId = new mongoose.Types.ObjectId();
  const installationId = Math.floor(Date.now() % 1_000_000_000) + Math.floor(Math.random() * 1000);
  const now = new Date();
  const workspaceId = await personalGlobalWorkspaceId(db, user.userId);
  await db.collection('githubaccounts').insertOne({
    _id: accountId,
    userId: String(user.userId),
    tenantId: String(user.tenantId),
    workspaceId: workspaceId.toString(),
    githubUserId: installationId,
    githubLogin: `gh-${accountId.toString()}`,
    accessToken: 'encrypted',
    createdAt: now,
    updatedAt: now,
  } as never);
  await db.collection('githubinstallations').insertOne({
    accountId,
    installationId,
    accountLogin: `gh-${accountId.toString()}`,
    accountType: 'User',
    repos: repos.map((repo, index) => {
      const [owner, name] = repo.fullName.split('/');
      return {
        repoId: index + 1,
        repoName: name,
        fullName: repo.fullName,
        private: false,
        permissions: { read: true, write: true },
      };
    }),
    createdAt: now,
    updatedAt: now,
  } as never);
  return {
    accountId: accountId.toString(),
    installationId,
    cleanup: async () => {
      await cleanupFixtures(db, {
        accountIds: [accountId.toString()],
        installationIds: [installationId],
      });
    },
  };
}

export interface CleanupFixturesInput {
  hostIds?: string[];
  controllerIds?: string[];
  workspaceIds?: string[];
  storageIds?: string[];
  containerIds?: string[];
  operationIds?: string[];
  accountIds?: string[];
  installationIds?: number[];
}

/** 精确清理本用例夹具（仅匹配传入的本用例 ObjectId/唯一 id）。 */
export async function cleanupFixtures(
  db: mongoose.mongo.Db,
  input: CleanupFixturesInput,
): Promise<void> {
  const hostIds = (input.hostIds ?? []).map((id) => oid(id));
  const controllerIds = (input.controllerIds ?? []).map((id) => oid(id));
  const workspaceIds = (input.workspaceIds ?? []).map((id) => oid(id));
  const storageIds = (input.storageIds ?? []).map((id) => oid(id));
  const containerIds = (input.containerIds ?? []).map((id) => oid(id));
  const operationIds = (input.operationIds ?? []).map((id) => oid(id));
  const accountIds = (input.accountIds ?? []).map((id) => oid(id));

  if (controllerIds.length > 0) {
    await db
      .collection('sessions')
      .deleteMany({ controllerId: { $in: controllerIds } })
      .catch(() => undefined);
    await db
      .collection('cloud_host_setup_operations')
      .deleteMany({ controllerId: { $in: controllerIds } })
      .catch(() => undefined);
    await db
      .collection('cloud_host_github_bindings')
      .deleteMany({ controllerId: { $in: controllerIds } })
      .catch(() => undefined);
    await db
      .collection('controllerworkspaces')
      .deleteMany({ controllerId: { $in: controllerIds } })
      .catch(() => undefined);
    await db
      .collection('controllers')
      .deleteMany({ _id: { $in: controllerIds } })
      .catch(() => undefined);
  }
  if (workspaceIds.length > 0) {
    await db
      .collection('controllerworkspaces')
      .deleteMany({ _id: { $in: workspaceIds } })
      .catch(() => undefined);
  }
  if (hostIds.length > 0) {
    await db
      .collection('cloudhosts')
      .deleteMany({ _id: { $in: hostIds } })
      .catch(() => undefined);
  }
  if (storageIds.length > 0) {
    await db
      .collection('cloudstorages')
      .deleteMany({ _id: { $in: storageIds } })
      .catch(() => undefined);
  }
  if (containerIds.length > 0) {
    await db
      .collection('cloudcontainers')
      .deleteMany({
        $or: [
          { _id: { $in: containerIds } },
          { _id: { $in: containerIds.map((id) => id.toString()) } },
        ],
      })
      .catch(() => undefined);
    await db
      .collection('cloudcontainersecrets')
      .deleteMany({ containerId: { $in: containerIds.map((id) => id.toString()) } })
      .catch(() => undefined);
  }
  if (operationIds.length > 0) {
    await db
      .collection('cloud_host_setup_operations')
      .deleteMany({ _id: { $in: operationIds } })
      .catch(() => undefined);
  }
  if (accountIds.length > 0) {
    await db
      .collection('githubaccounts')
      .deleteMany({ _id: { $in: accountIds } })
      .catch(() => undefined);
    await db
      .collection('githubinstallations')
      .deleteMany({ accountId: { $in: accountIds } })
      .catch(() => undefined);
  }
  if (input.installationIds && input.installationIds.length > 0) {
    await db
      .collection('githubinstallations')
      .deleteMany({ installationId: { $in: input.installationIds } })
      .catch(() => undefined);
  }
}
