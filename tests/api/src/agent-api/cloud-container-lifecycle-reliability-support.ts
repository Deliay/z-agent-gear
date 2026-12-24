import mongoose from 'mongoose';
import {
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  STORAGE_ENABLED,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  getRedis,
  closeRedis,
  redisSetWithTtl,
  redisGet,
  redisTtl,
  redisDel,
  ensureHarnessWorkload as baseEnsureHarnessWorkload,
  createHarnessContainer as baseCreateHarnessContainer,
  createMockModelServer,
  createProvider,
  deleteProvider,
  createCustomModel,
  deleteCustomModel,
  toggleModel,
  readContainerSecret,
  createFrontUser as baseCreateFrontUser,
  fundFrontUser,
  personalGlobalWorkspaceId,
  type FrontUser,
  type GqlRawResult,
  type GqlErrorItem,
} from './cloud-host-list-query-performance-support.js';

export {
  API_URL,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  STORAGE_ENABLED,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  getRedis,
  closeRedis,
  redisSetWithTtl,
  redisGet,
  redisTtl,
  redisDel,
  createMockModelServer,
  createProvider,
  deleteProvider,
  createCustomModel,
  deleteCustomModel,
  toggleModel,
  readContainerSecret,
  fundFrontUser,
  personalGlobalWorkspaceId,
};
export type { FrontUser, GqlRawResult, GqlErrorItem };

export const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');
export const ADMIN_GRAPHQL_URL = process.env.ADMIN_API_URL || 'http://localhost:10003/graphql';
export const ADMIN_API_BASE = ADMIN_GRAPHQL_URL.replace(/\/graphql\/?$/, '');
export const HAS_ADMIN = Boolean(process.env.ADMIN_API_URL && INTERNAL_API_TOKEN);

export async function createFrontUser(): Promise<FrontUser> {
  return baseCreateFrontUser();
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function buildEventId(
  eventType: 'cloud-host.ready' | 'cloud-host.terminal' | 'billing.revoke-by-host',
  hostId: string,
  containerId: string,
): string {
  return `${eventType}:${hostId}:${containerId}`;
}

// ---------------------------------------------------------------------------
// Mongo fixtures
// ---------------------------------------------------------------------------

export interface ControllerWorkspaceFixture {
  controllerId: string;
  workspaceId: string;
  keyId: string;
}

export async function seedControllerWithLegacyWorkspace(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: { controllerId?: string; workspaceId?: string; path?: string } = {},
): Promise<ControllerWorkspaceFixture> {
  const controllerId = overrides.controllerId ?? new mongoose.Types.ObjectId().toString();
  const workspaceId = overrides.workspaceId ?? new mongoose.Types.ObjectId().toString();
  const keyId = new mongoose.Types.ObjectId().toString();
  const now = new Date();
  const suffix = uniqueSuffix();
  await db.collection('controllers').insertOne({
    _id: oid(controllerId),
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    workspaceId: oid(workspaceId),
    name: `ccrl-ctrl-${suffix}`,
    hostname: `ccrl-host-${suffix}`,
    type: 'cloud',
    status: 'online',
    keyId: oid(keyId),
    version: '2.23.0',
    lastHeartbeatAt: now,
    platform: 'linux',
    homeDir: '/home/worker',
    ptyAvailable: false,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('controllerworkspaces').insertOne({
    _id: oid(workspaceId),
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    controllerId: oid(controllerId),
    name: `ws-${suffix}`,
    path: overrides.path ?? `/home/worker/workspace-${suffix}`,
    isEnabled: true,
    isGitRepo: null,
    defaultBranch: null,
    createdAt: now,
    updatedAt: now,
  });
  return { controllerId, workspaceId, keyId };
}

export async function seedCloudHost(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const resourceWorkspaceId = overrides.resourceWorkspaceId
    ? oid(String(overrides.resourceWorkspaceId))
    : await personalGlobalWorkspaceId(db, user.userId);
  const status = String(overrides.status ?? 'STARTING');
  const createdAt =
    overrides.createdAt instanceof Date ? overrides.createdAt : new Date();
  const updatedAt =
    overrides.updatedAt instanceof Date
      ? overrides.updatedAt
      : overrides.updatedAt !== undefined
        ? new Date(String(overrides.updatedAt))
        : createdAt;
  const doc: Record<string, unknown> = {
    _id,
    userId: overrides.userId ? oid(String(overrides.userId)) : oid(user.userId),
    tenantId: overrides.tenantId ? oid(String(overrides.tenantId)) : oid(user.tenantId),
    name: overrides.name ?? `ccrl-host-${_id.toString().slice(-6)}`,
    harnessKeys: overrides.harnessKeys ?? ['opencode'],
    harnessTypes: overrides.harnessTypes ?? ['OPENCODE'],
    status,
    controllerId: overrides.controllerId
      ? oid(String(overrides.controllerId))
      : new mongoose.Types.ObjectId(),
    keyId: overrides.keyId ? oid(String(overrides.keyId)) : new mongoose.Types.ObjectId(),
    workingDirectoryId:
      overrides.workingDirectoryId !== undefined
        ? overrides.workingDirectoryId === null
          ? null
          : oid(String(overrides.workingDirectoryId))
        : null,
    workspaceId:
      overrides.workspaceId !== undefined
        ? overrides.workspaceId === null
          ? null
          : oid(String(overrides.workspaceId))
        : null,
    resourceWorkspaceId,
    containerId: overrides.containerId !== undefined ? overrides.containerId : null,
    storageId:
      overrides.storageId !== undefined && overrides.storageId !== null
        ? oid(String(overrides.storageId))
        : null,
    defaultSessionId:
      overrides.defaultSessionId !== undefined && overrides.defaultSessionId !== null
        ? oid(String(overrides.defaultSessionId))
        : null,
    githubAccountId: null,
    createDefaultSession: overrides.createDefaultSession ?? true,
    startedAt: overrides.startedAt instanceof Date ? overrides.startedAt : createdAt,
    readyAt:
      overrides.readyAt instanceof Date
        ? overrides.readyAt
        : status === 'RUNNING'
          ? createdAt
          : null,
    stoppedAt: overrides.stoppedAt instanceof Date ? overrides.stoppedAt : null,
    failureReason: overrides.failureReason ?? null,
    deletedAt: overrides.deletedAt instanceof Date ? overrides.deletedAt : null,
    specId: null,
    specName: null,
    specCpu: null,
    specMemoryGi: null,
    specEphemeralStorageGi: null,
    createdAt,
    updatedAt,
  };
  await db.collection('cloudhosts').insertOne(doc);
  return _id.toString();
}

export async function seedCloudContainer(
  db: mongoose.mongo.Db,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    name: overrides.name ?? `ccrl-container-${_id.toString().slice(-6)}`,
    namespace: 'zag-cloud',
    image: 'worker:test',
    hostId: overrides.hostId !== undefined ? String(overrides.hostId) : null,
    purpose: overrides.purpose ?? 'harness',
    status: overrides.status ?? 'online',
    harnessTypes: overrides.harnessTypes ?? ['opencode'],
    userId: overrides.userId !== undefined ? String(overrides.userId) : null,
    tenantId: overrides.tenantId !== undefined ? String(overrides.tenantId) : null,
    workspaceId: overrides.workspaceId !== undefined ? String(overrides.workspaceId) : null,
    containerApiKeyId: null,
    controllerKeyId: null,
    exitReason: overrides.exitReason ?? null,
    mustFailure: overrides.mustFailure ?? false,
    storageId: overrides.storageId ?? null,
    storagePvcName: overrides.storagePvcName ?? null,
    storageWorkspaceId: overrides.storageWorkspaceId ?? null,
    storageArchiveStatus: overrides.storageArchiveStatus ?? null,
    storageArchiveId: overrides.storageArchiveId ?? null,
    storageArchiveFileName: overrides.storageArchiveFileName ?? null,
    storageArchiveSkipped: overrides.storageArchiveSkipped ?? null,
    billingAccountId: null,
    createdAt:
      overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt:
      overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  };
  await db.collection('cloudcontainers').insertOne(doc);
  return _id.toString();
}

export async function seedCloudStorage(
  db: mongoose.mongo.Db,
  overrides: Record<string, unknown> & { userId: string; tenantId: string },
): Promise<string> {
  const _id = overrides._id ? oid(String(overrides._id)) : new mongoose.Types.ObjectId();
  const now = new Date();
  const resourceWorkspaceId = overrides.resourceWorkspaceId
    ? oid(String(overrides.resourceWorkspaceId))
    : await personalGlobalWorkspaceId(db, overrides.userId);
  const name = String(overrides.name ?? `ccrl-storage-${_id.toString().slice(-6)}`);
  await db.collection('cloudstorages').insertOne({
    _id,
    name,
    nameKey: name.toLowerCase(),
    sizeGi: overrides.sizeGi ?? 10,
    status: overrides.status ?? 'ATTACHED',
    tenantId: oid(overrides.tenantId),
    resourceWorkspaceId,
    createdBy: oid(overrides.userId),
    pvcName: `zag-storage-${_id.toString()}`,
    storageClass: null,
    attachedCloudHostId: overrides.attachedCloudHostId
      ? oid(String(overrides.attachedCloudHostId))
      : null,
    attachedControllerId: overrides.attachedControllerId
      ? oid(String(overrides.attachedControllerId))
      : null,
    attachedBy: overrides.attachedCloudHostId ? oid(overrides.userId) : null,
    attachedAt: overrides.attachedCloudHostId ? now : null,
    attachFromStatus: overrides.attachedCloudHostId ? 'IDLE' : null,
    lastContainerId: null,
    usageBytes: overrides.usageBytes ?? null,
    usageUpdatedAt: null,
    currentArchive: overrides.currentArchive ?? null,
    currentRestore: overrides.currentRestore ?? null,
    billingAccountId: null,
    billingRate: 'FULL',
    billingStartedAt: now,
    failureReason: null,
    destroyReason: null,
    destroyedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return _id.toString();
}

export interface CloudCallbackOutboxInput {
  eventId?: string;
  target: 'agent-api' | 'admin-api';
  eventType: 'cloud-host.ready' | 'cloud-host.terminal' | 'billing.revoke-by-host';
  hostId: string;
  containerId: string;
  payload?: Record<string, unknown>;
  nextAttemptAt?: Date;
  createdAt?: Date;
  claimedAt?: Date | null;
  claimedBy?: string | null;
  delivered?: boolean;
  failed?: boolean;
  attempts?: number;
}

export async function seedCloudCallbackOutbox(
  db: mongoose.mongo.Db,
  input: CloudCallbackOutboxInput,
): Promise<string> {
  const createdAt = input.createdAt ?? new Date();
  const eventId =
    input.eventId ?? buildEventId(input.eventType, input.hostId, input.containerId);
  await db.collection('cloudcallbackoutbox').insertOne({
    _id: new mongoose.Types.ObjectId(),
    eventId,
    target: input.target,
    eventType: input.eventType,
    hostId: input.hostId,
    containerId: input.containerId,
    payload: input.payload ?? {},
    delivered: input.delivered ?? false,
    deliveredAt: null,
    attempts: input.attempts ?? 0,
    nextAttemptAt: input.nextAttemptAt ?? createdAt,
    lastError: null,
    claimedAt: input.claimedAt ?? null,
    claimedBy: input.claimedBy ?? null,
    failed: input.failed ?? false,
    createdAt,
  });
  return eventId;
}

export async function readCloudCallbackOutbox(
  db: mongoose.mongo.Db,
  eventId: string,
): Promise<Record<string, any> | null> {
  return db.collection('cloudcallbackoutbox').findOne({ eventId });
}

export async function deleteCloudCallbackOutbox(
  db: mongoose.mongo.Db,
  eventIds: string[] = [],
): Promise<void> {
  if (eventIds.length === 0) return;
  await db.collection('cloudcallbackoutbox').deleteMany({ eventId: { $in: eventIds } });
}

export async function waitForOutboxDelivered(
  db: mongoose.mongo.Db,
  eventId: string,
  timeoutMs = 60_000,
): Promise<Record<string, any>> {
  return waitFor(
    async () => {
      const doc = await readCloudCallbackOutbox(db, eventId);
      return doc?.delivered === true ? doc : null;
    },
    { label: `outbox delivered ${eventId}`, timeoutMs, intervalMs: 500 },
  );
}

export async function waitForOutboxFailed(
  db: mongoose.mongo.Db,
  eventId: string,
  timeoutMs = 60_000,
): Promise<Record<string, any>> {
  return waitFor(
    async () => {
      const doc = await readCloudCallbackOutbox(db, eventId);
      return doc?.failed === true ? doc : null;
    },
    { label: `outbox failed ${eventId}`, timeoutMs, intervalMs: 500 },
  );
}

// ---------------------------------------------------------------------------
// Redis helpers
// ---------------------------------------------------------------------------

export async function redisSetPx(key: string, value: string, ttlMs: number): Promise<void> {
  await getRedis().set(key, value, 'PX', ttlMs);
}

export async function redisPttl(key: string): Promise<number> {
  return getRedis().pttl(key);
}

export async function redisExists(key: string): Promise<boolean> {
  return (await getRedis().exists(key)) > 0;
}

export async function cleanupRedisKeys(keys: string[]): Promise<void> {
  const existing = keys.filter(Boolean);
  if (existing.length === 0) return;
  await redisDel(...existing).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

export async function postAgentInternalRaw(
  path: string,
  body?: Record<string, unknown>,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${AGENT_API_BASE}${path}`, {
    method: 'POST',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export async function postAgentInternal(
  path: string,
  body?: Record<string, unknown>,
  token = INTERNAL_API_TOKEN,
): Promise<Response> {
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  return postAgentInternalRaw(path, body, token);
}

export async function postAdminInternalRaw(
  path: string,
  body?: Record<string, unknown>,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${ADMIN_API_BASE}${path}`, {
    method: 'POST',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export async function postAdminInternal(
  path: string,
  body?: Record<string, unknown>,
  token = INTERNAL_API_TOKEN,
): Promise<Response> {
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  return postAdminInternalRaw(path, body, token);
}

export async function postCloudController(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!CLOUD_CONTROLLER_INTERNAL_TOKEN) {
    throw new Error('CLOUD_CONTROLLER_INTERNAL_TOKEN is required');
  }
  return fetch(`${CLOUD_CONTROLLER_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${CLOUD_CONTROLLER_INTERNAL_TOKEN}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

export async function deleteCloudControllerContainer(containerId: string): Promise<Response> {
  return postCloudController(`/internal/containers/${encodeURIComponent(containerId)}`, {
    method: 'DELETE',
  });
}

export async function ensureHarnessWorkload(db: mongoose.mongo.Db): Promise<string> {
  return baseEnsureHarnessWorkload(db);
}

export async function createHarnessContainerForHost(
  db: mongoose.mongo.Db,
  input: {
    hostId: string;
    userId: string;
    tenantId: string;
    workspaceId?: string;
    harnessTypes?: string[];
    hostName?: string;
    secrets?: Record<string, string>;
  },
): Promise<{ id: string }> {
  const workloadId = await ensureHarnessWorkload(db);
  return baseCreateHarnessContainer(
    CLOUD_CONTROLLER_URL,
    CLOUD_CONTROLLER_INTERNAL_TOKEN,
    {
      hostId: input.hostId,
      userId: input.userId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      hostName: input.hostName ?? `ccrl-harness-${uniqueSuffix()}`,
      harnessTypes: input.harnessTypes ?? ['opencode'],
      secrets: input.secrets,
      workloadPlan: [
        { workloadId, params: {}, implicit: false, required: true },
      ],
    },
  );
}

export async function deleteContainerById(containerId: string): Promise<void> {
  await deleteCloudControllerContainer(containerId).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Billing helpers
// ---------------------------------------------------------------------------

export async function readBillingBalance(
  db: mongoose.mongo.Db,
  userId: string,
): Promise<number> {
  const account = await db.collection('billingaccounts').findOne({
    ownerType: 'tenant',
    ownerId: String(userId),
  });
  return Number(account?.cashBalance ?? 0);
}

export async function chargeHost(
  db: mongoose.mongo.Db,
  userId: string,
  hostId: string,
): Promise<{ accountId: string; before: number; after: number }> {
  await fundFrontUser(userId, userId);
  const account = await db.collection('billingaccounts').findOne({
    ownerType: 'tenant',
    ownerId: String(userId),
  });
  if (!account) throw new Error('billing account not found');
  const accountId = String(account._id);
  const before = Number(account.cashBalance ?? 0);
  const res = await postAdminInternal('/internal/billing/charges', {
    accountId,
    productId: 'cloud_host.create',
    quantity: 1,
    idempotentKey: `cloud_host.create:${hostId}`,
    refType: 'cloud_host',
    refId: hostId,
    description: 'ccrl billing fixture',
  });
  if (res.status !== 200) {
    throw new Error(`chargeHost failed: ${res.status} ${await res.text()}`);
  }
  const after = await readBillingBalance(db, userId);
  return { accountId, before, after };
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

export interface HostFixtureCleanup {
  hostIds?: string[];
  controllerIds?: string[];
  controllerWorkspaceIds?: string[];
  storageIds?: string[];
  containerIds?: string[];
  outboxEventIds?: string[];
}

export async function cleanupHostFixtures(
  db: mongoose.mongo.Db,
  input: HostFixtureCleanup,
): Promise<void> {
  const hostObjectIds = (input.hostIds ?? []).map((id) => oid(id));
  const controllerObjectIds = (input.controllerIds ?? []).map((id) => oid(id));
  const workspaceObjectIds = (input.controllerWorkspaceIds ?? []).map((id) => oid(id));
  const storageObjectIds = (input.storageIds ?? []).map((id) => oid(id));
  const containerObjectIds = (input.containerIds ?? []).map((id) => oid(id));

  if (input.outboxEventIds?.length) {
    await db
      .collection('cloudcallbackoutbox')
      .deleteMany({ eventId: { $in: input.outboxEventIds } })
      .catch(() => undefined);
  }
  if (controllerObjectIds.length) {
    await db
      .collection('sessions')
      .deleteMany({ controllerId: { $in: controllerObjectIds } })
      .catch(() => undefined);
    await db
      .collection('controllerworkspaces')
      .deleteMany({ controllerId: { $in: controllerObjectIds } })
      .catch(() => undefined);
    await db
      .collection('controllers')
      .deleteMany({ _id: { $in: controllerObjectIds } })
      .catch(() => undefined);
  }
  if (workspaceObjectIds.length) {
    await db
      .collection('controllerworkspaces')
      .deleteMany({ _id: { $in: workspaceObjectIds } })
      .catch(() => undefined);
  }
  if (hostObjectIds.length) {
    await db
      .collection('cloudhosts')
      .deleteMany({ _id: { $in: hostObjectIds } })
      .catch(() => undefined);
  }
  if (storageObjectIds.length) {
    await db
      .collection('cloudstorages')
      .deleteMany({ _id: { $in: storageObjectIds } })
      .catch(() => undefined);
  }
  if (containerObjectIds.length) {
    await db
      .collection('cloudcontainers')
      .deleteMany({ _id: { $in: containerObjectIds } })
      .catch(() => undefined);
    await db
      .collection('cloudcontainersecrets')
      .deleteMany({ containerId: { $in: containerObjectIds.map((id) => id.toString()) } })
      .catch(() => undefined);
  }
}
