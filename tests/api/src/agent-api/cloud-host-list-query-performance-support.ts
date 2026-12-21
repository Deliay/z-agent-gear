import mongoose from 'mongoose';
import Redis from 'ioredis';
import { createFrontUser as baseCreateFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import { startMockServer, type MockModelSpec, type MockServer } from '../mock-server.js';

export { baseCreateFrontUser as createFrontUser };
export { personalGlobalWorkspaceId };
export { fundFrontUser } from './funding.js';
export type { FrontUser };

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');
export const AGENT_API_BASE_URL = AGENT_API_BASE;
export const CLOUD_CONTROLLER_URL = (
  process.env.CLOUD_CONTROLLER_URL || 'http://localhost:10004'
).replace(/\/+$/, '');
export const CLOUD_CONTROLLER_INTERNAL_TOKEN = process.env.CLOUD_CONTROLLER_INTERNAL_TOKEN;
export const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN;
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL;
export const HAS_MONGO = Boolean(MONGODB_URI);
export const HAS_REDIS = Boolean(REDIS_URL);
export const HAS_CLOUD_CONTROLLER = Boolean(
  CLOUD_CONTROLLER_URL && CLOUD_CONTROLLER_INTERNAL_TOKEN,
);
export const HAS_INTERNAL_TOKEN = Boolean(INTERNAL_API_TOKEN);
export const STORAGE_ENABLED = process.env.CLOUD_STORAGE_ENABLED !== 'false';

export interface GqlErrorItem {
  message: string;
  extensions?: { code?: string; details?: unknown };
}

export interface GqlRawResult<T = any> {
  data?: T;
  errors?: GqlErrorItem[];
}

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
}

export async function gqlRaw<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<GqlRawResult<T>> {
  const res = await gqlRequest(query, variables, token, extraHeaders);
  return (await res.json()) as GqlRawResult<T>;
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const body = await gqlRaw<T>(query, variables, token, extraHeaders);
  if (body.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`);
  }
  return body.data as T;
}

export async function gqlError(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<{ message: string; code?: string; messageAll: string; errors: GqlErrorItem[] }> {
  const body = await gqlRaw(query, variables, token, extraHeaders);
  const errors = body.errors ?? [];
  return {
    message: errors[0]?.message ?? '',
    code: errors[0]?.extensions?.code,
    messageAll: errors.map((error) => error.message).join('; '),
    errors,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  fn: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  optionsOrLabel: string | { label?: string; timeoutMs?: number; intervalMs?: number } = {},
  timeoutMs = 45_000,
  intervalMs = 250,
): Promise<T> {
  const label = typeof optionsOrLabel === 'string' ? optionsOrLabel : optionsOrLabel.label ?? 'condition';
  const timeout =
    typeof optionsOrLabel === 'string' ? timeoutMs : optionsOrLabel.timeoutMs ?? timeoutMs;
  const interval =
    typeof optionsOrLabel === 'string' ? intervalMs : optionsOrLabel.intervalMs ?? intervalMs;
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value as T;
    } catch (err) {
      lastError = err;
    }
    await sleep(interval);
  }
  throw new Error(
    `waitFor timeout: ${label}${lastError ? ` (last error: ${String(lastError)})` : ''}`,
  );
}

export async function getDb(): Promise<mongoose.mongo.Db> {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required');
  if (mongoose.connection.readyState === 0) await mongoose.connect(MONGODB_URI);
  return mongoose.connection.db!;
}

export async function closeMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}

export function oid(value?: string | mongoose.Types.ObjectId): mongoose.Types.ObjectId {
  if (value instanceof mongoose.Types.ObjectId) return value;
  return new mongoose.Types.ObjectId(value);
}

function oidOrNull(value: unknown): mongoose.Types.ObjectId | null {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  return new mongoose.Types.ObjectId(String(value));
}

function dateOrNull(value: unknown, fallback: Date | null = null): Date | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  return value instanceof Date ? value : new Date(String(value));
}

function dateValue(value: unknown, fallback: Date): Date {
  if (value === undefined || value === null) return fallback;
  return value instanceof Date ? value : new Date(String(value));
}

export async function seedController(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const workspaceId =
    overrides.workspaceId !== undefined
      ? oidOrNull(overrides.workspaceId)
      : await personalGlobalWorkspaceId(db, user.userId);
  const doc: Record<string, unknown> = {
    _id,
    userId: oidOrNull(overrides.userId) ?? oid(user.userId),
    tenantId: oidOrNull(overrides.tenantId) ?? oid(user.tenantId),
    workspaceId,
    name: overrides.name ?? `cloud-ctrl-${_id.toString().slice(-6)}`,
    hostname: overrides.hostname ?? `cloud-host-${_id.toString().slice(-6)}`,
    type: overrides.type ?? 'cloud',
    status: overrides.status ?? 'online',
    keyId: oidOrNull(overrides.keyId) ?? new mongoose.Types.ObjectId(),
    version: overrides.version ?? '2.23.0',
    lastHeartbeatAt: dateOrNull(overrides.lastHeartbeatAt, now),
    platform: overrides.platform ?? 'linux',
    worktreeDir: overrides.worktreeDir ?? null,
    homeDir: overrides.homeDir ?? '/home/worker',
    ptyAvailable: overrides.ptyAvailable ?? false,
    createdAt: dateValue(overrides.createdAt, now),
    updatedAt: dateValue(overrides.updatedAt, now),
    ...Object.fromEntries(
      Object.entries(overrides).filter(
        ([key]) =>
          ![
            '_id',
            'userId',
            'tenantId',
            'workspaceId',
            'keyId',
            'lastHeartbeatAt',
            'createdAt',
            'updatedAt',
          ].includes(key),
      ),
    ),
  };
  await db.collection('controllers').insertOne(doc as never);
  return _id.toString();
}

export async function seedCloudHost(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const resourceWorkspaceId =
    overrides.resourceWorkspaceId !== undefined
      ? oidOrNull(overrides.resourceWorkspaceId)
      : await personalGlobalWorkspaceId(db, user.userId);
  const workingDirectoryId = oidOrNull(overrides.workingDirectoryId);
  const workspaceId =
    overrides.workspaceId !== undefined
      ? oidOrNull(overrides.workspaceId)
      : workingDirectoryId;
  const status = String(overrides.status ?? 'RUNNING');
  const createdAt = dateValue(overrides.createdAt, now);
  const doc: Record<string, unknown> = {
    _id,
    userId: oidOrNull(overrides.userId) ?? oid(user.userId),
    tenantId: oidOrNull(overrides.tenantId) ?? oid(user.tenantId),
    name: overrides.name ?? `host-${_id.toString().slice(-6)}`,
    harnessKeys: overrides.harnessKeys ?? ['opencode'],
    harnessTypes: overrides.harnessTypes ?? ['OPENCODE'],
    status,
    controllerId: oidOrNull(overrides.controllerId) ?? new mongoose.Types.ObjectId(),
    keyId: oidOrNull(overrides.keyId) ?? new mongoose.Types.ObjectId(),
    workingDirectoryId,
    workspaceId,
    resourceWorkspaceId,
    containerId: overrides.containerId ?? null,
    storageId: oidOrNull(overrides.storageId),
    defaultSessionId: oidOrNull(overrides.defaultSessionId),
    githubAccountId: oidOrNull(overrides.githubAccountId),
    createDefaultSession: overrides.createDefaultSession ?? false,
    startedAt: dateOrNull(overrides.startedAt, createdAt),
    readyAt: dateOrNull(overrides.readyAt, status === 'RUNNING' ? createdAt : null),
    stoppedAt: dateOrNull(overrides.stoppedAt, null),
    failureReason: overrides.failureReason ?? null,
    deletedAt: dateOrNull(overrides.deletedAt, null),
    specId: overrides.specId ?? null,
    specName: overrides.specName ?? null,
    specCpu: overrides.specCpu ?? null,
    specMemoryGi: overrides.specMemoryGi ?? null,
    specEphemeralStorageGi: overrides.specEphemeralStorageGi ?? null,
    createdAt,
    updatedAt: dateValue(overrides.updatedAt, createdAt),
    ...Object.fromEntries(
      Object.entries(overrides).filter(
        ([key]) =>
          ![
            '_id',
            'userId',
            'tenantId',
            'controllerId',
            'keyId',
            'workingDirectoryId',
            'workspaceId',
            'resourceWorkspaceId',
            'storageId',
            'defaultSessionId',
            'githubAccountId',
            'startedAt',
            'readyAt',
            'stoppedAt',
            'deletedAt',
            'createdAt',
            'updatedAt',
          ].includes(key),
      ),
    ),
  };
  await db.collection('cloudhosts').insertOne(doc as never);
  return _id.toString();
}

export async function seedWorkingDirectory(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  input: {
    id?: string;
    controllerId: string;
    path: string;
    legacyOnly?: boolean;
    name?: string;
    userId?: string;
    tenantId?: string;
  },
): Promise<string> {
  const _id = input.id ? oid(input.id) : new mongoose.Types.ObjectId();
  const now = new Date();
  const doc = {
    _id,
    userId: oid(input.userId ?? user.userId),
    tenantId: oid(input.tenantId ?? user.tenantId),
    controllerId: oid(input.controllerId),
    name: input.name ?? input.path.split('/').filter(Boolean).pop() ?? 'workspace',
    path: input.path,
    isEnabled: true,
    isGitRepo: null,
    defaultBranch: null,
    createdAt: now,
    updatedAt: now,
  };
  await db
    .collection(input.legacyOnly ? 'controllerworkspaces' : 'workingdirectories')
    .insertOne(doc as never);
  return _id.toString();
}

export async function seedCloudStorage(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const name = String(overrides.name ?? `storage-${_id.toString().slice(-6)}`);
  const resourceWorkspaceId =
    overrides.resourceWorkspaceId !== undefined
      ? oidOrNull(overrides.resourceWorkspaceId)
      : await personalGlobalWorkspaceId(db, user.userId);
  const doc: Record<string, unknown> = {
    _id,
    name,
    nameKey: overrides.nameKey ?? name.toLocaleLowerCase(),
    sizeGi: overrides.sizeGi ?? 10,
    status: overrides.status ?? 'IDLE',
    tenantId: oidOrNull(overrides.tenantId) ?? oid(user.tenantId),
    resourceWorkspaceId,
    createdBy: oidOrNull(overrides.createdBy) ?? oid(user.userId),
    pvcName: overrides.pvcName ?? `zag-storage-${_id.toString()}`,
    storageClass: overrides.storageClass ?? null,
    attachedCloudHostId: oidOrNull(overrides.attachedCloudHostId),
    attachedControllerId: oidOrNull(overrides.attachedControllerId),
    attachedBy: oidOrNull(overrides.attachedBy),
    attachedAt: dateOrNull(overrides.attachedAt, null),
    attachFromStatus: overrides.attachFromStatus ?? null,
    lastContainerId: overrides.lastContainerId ?? null,
    usageBytes: overrides.usageBytes ?? null,
    usageUpdatedAt: dateOrNull(overrides.usageUpdatedAt, null),
    currentArchive: overrides.currentArchive ?? null,
    currentRestore: overrides.currentRestore ?? null,
    forkedFromStorageId: oidOrNull(overrides.forkedFromStorageId),
    billingAccountId: overrides.billingAccountId ?? null,
    billingRate: overrides.billingRate ?? 'FULL',
    billingStartedAt: dateOrNull(overrides.billingStartedAt, null),
    failureReason: overrides.failureReason ?? null,
    destroyReason: overrides.destroyReason ?? null,
    destroyedAt: dateOrNull(overrides.destroyedAt, null),
    createdAt: dateValue(overrides.createdAt, now),
    updatedAt: dateValue(overrides.updatedAt, now),
  };
  await db.collection('cloudstorages').insertOne(doc as never);
  return _id.toString();
}

export async function seedCloudContainer(
  db: mongoose.mongo.Db,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    name: overrides.name ?? `chlp-container-${_id.toString()}`,
    hostId: overrides.hostId ?? null,
    controllerKeyId: overrides.controllerKeyId ?? null,
    containerApiKeyId: overrides.containerApiKeyId ?? null,
    userId: overrides.userId ?? null,
    tenantId: overrides.tenantId ?? null,
    workspaceId: overrides.workspaceId ?? null,
    purpose: overrides.purpose ?? 'harness',
    status: overrides.status ?? 'online',
    harnessTypes: overrides.harnessTypes ?? ['opencode'],
    agentGearVersion: overrides.agentGearVersion ?? null,
    expiresAt: dateOrNull(overrides.expiresAt, new Date(now.getTime() + 3600_000)),
    hostName: overrides.hostName ?? null,
    exitReason: overrides.exitReason ?? null,
    connectedAt: dateOrNull(overrides.connectedAt, null),
    exitedAt: dateOrNull(overrides.exitedAt, null),
    billingAccountId: overrides.billingAccountId ?? null,
    currentWorkloadName: overrides.currentWorkloadName ?? null,
    installedWorkloads: overrides.installedWorkloads ?? [],
    storageId: overrides.storageId ?? null,
    createdAt: dateValue(overrides.createdAt, now),
    updatedAt: dateValue(overrides.updatedAt, now),
  };
  await db.collection('cloudcontainers').insertOne(doc as never);
  return _id.toString();
}

export async function seedSession(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const workspaceId =
    overrides.workspaceId !== undefined
      ? oidOrNull(overrides.workspaceId)
      : await personalGlobalWorkspaceId(db, user.userId);
  const doc: Record<string, unknown> = {
    _id,
    userId: oidOrNull(overrides.userId) ?? oid(user.userId),
    tenantId: oidOrNull(overrides.tenantId) ?? oid(user.tenantId),
    workspaceId,
    controllerId: oidOrNull(overrides.controllerId) ?? new mongoose.Types.ObjectId(),
    controllerName: overrides.controllerName ?? 'cloud-controller',
    acpServerType: overrides.acpServerType ?? 'opencode',
    status: overrides.status ?? 'idling',
    statusSeq: overrides.statusSeq ?? 0,
    title: overrides.title ?? 'Test Session',
    externalSessionId:
      overrides.externalSessionId !== undefined
        ? overrides.externalSessionId
        : `ext-${_id.toString()}`,
    modelAccessMode: overrides.modelAccessMode ?? null,
    modes: [],
    availableModels: [],
    configOptions: [],
    authMethods: [],
    additionalDirectories: [],
    createdAt: dateValue(overrides.createdAt, now),
    updatedAt: dateValue(overrides.updatedAt, now),
  };
  await db.collection('sessions').insertOne(doc as never);
  return _id.toString();
}

export async function seedCloudHostSpec(
  db: mongoose.mongo.Db,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const _id = oidOrNull(overrides._id) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const doc = {
    _id,
    name: overrides.name ?? `spec-${_id.toString().slice(-6)}`,
    cpu: overrides.cpu ?? 4,
    memoryGi: overrides.memoryGi ?? 8,
    ephemeralStorageGi: overrides.ephemeralStorageGi ?? 20,
    whitelistEnabled: overrides.whitelistEnabled ?? false,
    allowedTenantIds: overrides.allowedTenantIds ?? [],
    isPreset: overrides.isPreset ?? false,
    presetKey: overrides.presetKey ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('cloudhostspecs').insertOne(doc as never);
  return _id.toString();
}

export async function deleteCloudHostSpec(db: mongoose.mongo.Db, id: string): Promise<void> {
  await db.collection('cloudhostspecs').deleteOne({ _id: oid(id) });
}

// ---------------------------------------------------------------------------
// Redis helpers
// ---------------------------------------------------------------------------

let redisClient: Redis | null = null;

export function getRedis(): Redis {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for Redis assertions');
  if (!redisClient) {
    redisClient = new Redis(REDIS_URL, {
      ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      retryStrategy: () => null,
      enableOfflineQueue: true,
      maxRetriesPerRequest: 1,
    });
  }
  return redisClient;
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    redisClient.disconnect();
    redisClient = null;
  }
}

export async function redisSetWithTtl(key: string, value: string, ttlSeconds: number): Promise<void> {
  await getRedis().set(key, value, 'EX', ttlSeconds);
}

export async function redisGet(key: string): Promise<string | null> {
  return getRedis().get(key);
}

export async function redisTtl(key: string): Promise<number> {
  return getRedis().ttl(key);
}

export async function redisDel(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await getRedis().del(...keys);
}

// ---------------------------------------------------------------------------
// Cloud-controller internal REST helpers (harness containers)
// ---------------------------------------------------------------------------

function cloudControllerHeaders(): Record<string, string> {
  if (!CLOUD_CONTROLLER_INTERNAL_TOKEN) {
    throw new Error('CLOUD_CONTROLLER_INTERNAL_TOKEN is required');
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${CLOUD_CONTROLLER_INTERNAL_TOKEN}`,
  };
}

export async function ensureHarnessWorkload(db: mongoose.mongo.Db): Promise<string> {
  const existing = await db
    .collection('cloudworkloads')
    .findOne({ harnessKey: 'opencode', workloadKind: 'harness' });
  if (existing) return String(existing._id);
  const _id = new mongoose.Types.ObjectId();
  const now = new Date();
  await db.collection('cloudworkloads').insertOne({
    _id,
    name: `OpenCode-chlp-${_id.toString().slice(-6)}`,
    workloadKind: 'harness',
    harnessType: 'OPENCODE',
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    acpCommand: 'opencode',
    acpArgs: ['acp'],
    probeCommand: 'opencode --version',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    visibility: 'public',
    visibleTenantIds: [],
    createdAt: now,
    updatedAt: now,
  } as never);
  return _id.toString();
}

export async function createHarnessContainer(
  cloudControllerBase: string,
  _token: string | undefined,
  input: {
    hostId: string;
    userId: string;
    tenantId: string;
    workspaceId?: string;
    hostName?: string;
    harnessTypes?: string[];
    refId?: string;
    containerApiKeyId?: string;
    expiresAt?: string;
    agentGearMinVersion?: string;
    secrets?: Record<string, string>;
    workloadPlan?: Array<Record<string, unknown>>;
    workloadId?: string;
  },
): Promise<{ id: string }> {
  const base = cloudControllerBase.replace(/\/+$/, '');
  const body: Record<string, unknown> = {
    purpose: 'harness',
    hostId: input.hostId,
    refId: input.refId ?? new mongoose.Types.ObjectId().toString(),
    userId: input.userId,
    tenantId: input.tenantId,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    hostName: input.hostName ?? `chlp-harness-${Date.now().toString(36)}`,
    harnessTypes: input.harnessTypes ?? ['opencode'],
    containerApiKeyId: input.containerApiKeyId ?? new mongoose.Types.ObjectId().toString(),
    expiresAt: input.expiresAt ?? new Date(Date.now() + 3600_000).toISOString(),
    agentGearMinVersion: input.agentGearMinVersion ?? '2.17.1',
    secrets: input.secrets ?? {
      hostEndpoint: 'wss://controller-api.internal',
      hostKey: 'zag_k_test_secret',
      modelApiKey: 'zag_sk_test_secret',
      modelBaseUrl: 'http://admin-api:8002/v1',
      modelIds: '[]',
      modelContextLengths: '{}',
      defaultWorkspace: '/home/worker/workspace',
    },
    ...(input.workloadPlan
      ? { workloadPlan: input.workloadPlan }
      : input.workloadId
        ? {
            workloadPlan: [
              { workloadId: input.workloadId, params: {}, implicit: false, required: true },
            ],
          }
        : {}),
  };
  const res = await fetch(`${base}/internal/containers`, {
    method: 'POST',
    headers: cloudControllerHeaders(),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`createHarnessContainer failed: ${res.status} ${text}`);
  }
  const parsed = JSON.parse(text) as { id: string };
  return { id: parsed.id };
}

export async function deleteContainer(
  cloudControllerBase: string,
  _token: string | undefined,
  containerId: string,
): Promise<void> {
  const base = cloudControllerBase.replace(/\/+$/, '');
  await fetch(`${base}/internal/containers/${containerId}`, {
    method: 'DELETE',
    headers: cloudControllerHeaders(),
  }).catch(() => undefined);
}

export async function readContainerSecret(
  db: mongoose.mongo.Db,
  containerId: string,
): Promise<Record<string, any> | null> {
  return db.collection('cloudcontainersecrets').findOne({ containerId });
}

// ---------------------------------------------------------------------------
// Model config / mock provider helpers
// ---------------------------------------------------------------------------

const CREATE_PROVIDER = `
  mutation CreateProvider($input: ProviderInput!) {
    createProvider(input: $input) {
      id name scope
      models { id name isEnabled }
    }
  }
`;
const DELETE_PROVIDER = `mutation($id: ID!) { deleteProvider(id: $id) }`;
const CREATE_CUSTOM_MODEL = `
  mutation CreateCustomModel($input: CustomModelInput!) {
    createCustomModel(input: $input) { id name contextLength isCustom }
  }
`;
const DELETE_CUSTOM_MODEL = `mutation($id: ID!) { deleteCustomModel(id: $id) { id } }`;
const TOGGLE_MODEL = `
  mutation($id: ID!) { toggleModel(id: $id) { id isEnabled } }
`;

export async function createMockModelServer(
  models: MockModelSpec[],
): Promise<MockServer> {
  return startMockServer(models);
}

export async function createProvider(
  token: string,
  port: number,
  name: string,
): Promise<{ providerId: string; models: Array<{ id: string; name: string; isEnabled: boolean }> }> {
  const data = await gql<{
    createProvider: { id: string; models: Array<{ id: string; name: string; isEnabled: boolean }> };
  }>(
    CREATE_PROVIDER,
    {
      input: {
        name,
        type: 'OpenAI',
        endpoint: `http://127.0.0.1:${port}/v1`,
        credentialType: 'api_key',
        credentialValue: 'sk-test-fake-key',
      },
    },
    token,
  );
  return { providerId: data.createProvider.id, models: data.createProvider.models };
}

export async function deleteProvider(token: string, providerId: string): Promise<void> {
  if (!providerId) return;
  await gql(DELETE_PROVIDER, { id: providerId }, token).catch(() => undefined);
}

export async function createCustomModel(
  token: string,
  providerId: string,
  name: string,
  contextLength = 4096,
): Promise<{ id: string; name: string; contextLength: number | null }> {
  const data = await gql<{
    createCustomModel: { id: string; name: string; contextLength: number | null };
  }>(
    CREATE_CUSTOM_MODEL,
    { input: { providerId, name, contextLength } },
    token,
  );
  return data.createCustomModel;
}

export async function deleteCustomModel(token: string, modelId: string): Promise<void> {
  if (!modelId) return;
  await gql(DELETE_CUSTOM_MODEL, { id: modelId }, token).catch(() => undefined);
}

export async function toggleModel(
  token: string,
  modelId: string,
): Promise<{ id: string; isEnabled: boolean }> {
  const data = await gql<{ toggleModel: { id: string; isEnabled: boolean } }>(
    TOGGLE_MODEL,
    { id: modelId },
    token,
  );
  return data.toggleModel;
}

// ---------------------------------------------------------------------------
// Agent-api internal callbacks
// ---------------------------------------------------------------------------

export async function postAgentInternal(
  path: string,
  body: Record<string, unknown>,
  token = INTERNAL_API_TOKEN,
): Promise<Response> {
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  return fetch(`${AGENT_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

export function archiveCallback(
  storageId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return postAgentInternal(`/internal/cloud-storages/${storageId}/archives`, body);
}

export function restoreCallback(
  storageId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return postAgentInternal(`/internal/cloud-storages/${storageId}/restores`, body);
}

export async function markCloudStorageOperationsSucceeded(
  db: mongoose.mongo.Db,
  storageId: string,
  type?: 'archive' | 'restore',
): Promise<void> {
  const filter: Record<string, unknown> = {
    storageId,
    status: { $in: ['pending', 'running'] },
    ...(type ? { type } : {}),
  };
  await db.collection('cloudstorageoperations').updateMany(filter, {
    $set: { status: 'succeeded', finishedAt: new Date(), updatedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------
// Team workspace fixture (owner/admin/developer/non-member via internal API)
// ---------------------------------------------------------------------------

const CREATE_TENANT_WORKSPACE = `
  mutation CreateTenantWorkspace($name: String!) {
    createTenantWorkspace(name: $name) { id name type memberCount myRole readOnly }
  }
`;
const ADD_TENANT_WORKSPACE_MEMBER = `
  mutation AddTenantWorkspaceMember($workspaceId: ID!, $userId: ID!) {
    addTenantWorkspaceMember(workspaceId: $workspaceId, userId: $userId) {
      id memberCount
    }
  }
`;

export async function createTeamWorkspaceFixture(
  admin: FrontUser,
  developer?: FrontUser,
): Promise<{ tenantId: string; globalWorkspaceId: string; workspaceId: string }> {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const teamRes = await postAgentInternal('/internal/tenants', {
    name: `chlp-team-${suffix}`.slice(0, 60),
  });
  const teamText = await teamRes.text();
  if (teamRes.status !== 201) {
    throw new Error(`create team tenant failed: ${teamRes.status} ${teamText}`);
  }
  const team = JSON.parse(teamText) as {
    tenant: { id: string };
    globalWorkspace: { id: string };
  };
  const tenantId = team.tenant.id;
  const globalWorkspaceId = team.globalWorkspace.id;

  const addMember = async (username: string, role: 'admin' | 'developer') => {
    const res = await postAgentInternal(`/internal/tenants/${tenantId}/members`, {
      username,
      role,
    });
    const text = await res.text();
    if (![200, 201].includes(res.status)) {
      throw new Error(`add team member failed: ${res.status} ${text}`);
    }
  };
  await addMember(admin.username, 'admin');
  if (developer) await addMember(developer.username, 'developer');

  const created = await gql<{ createTenantWorkspace: { id: string } }>(
    CREATE_TENANT_WORKSPACE,
    { name: `chlp-normal-${suffix}` },
    admin.token,
    { 'x-workspace-id': globalWorkspaceId },
  );
  const workspaceId = created.createTenantWorkspace.id;
  if (developer) {
    await gql(
      ADD_TENANT_WORKSPACE_MEMBER,
      { workspaceId, userId: developer.userId },
      admin.token,
      { 'x-workspace-id': globalWorkspaceId },
    );
  }
  return { tenantId, globalWorkspaceId, workspaceId };
}

export async function readIndexes(
  db: mongoose.mongo.Db,
  collection: string,
): Promise<Array<{ name?: string; key: Record<string, unknown>; unique?: boolean; partialFilterExpression?: Record<string, unknown> }>> {
  try {
    return (await db.collection(collection).indexes()) as never;
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 26) return [];
    throw err;
  }
}

export async function createFreshFrontUser(): Promise<FrontUser> {
  return baseCreateFrontUser();
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
