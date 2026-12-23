import mongoose from 'mongoose';
import { adminGql, adminGqlRequest, ensureAdminLogin } from './helpers.js';
import {
  API_URL,
  AGENT_API_BASE,
  ADMIN_GRAPHQL_URL,
  ADMIN_API_BASE,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_INTERNAL_TOKEN,
  HAS_CLOUD_CONTROLLER,
  HAS_ADMIN,
  STORAGE_ENABLED,
  createFrontUser,
  fundFrontUser,
  personalGlobalWorkspaceId,
  uniqueSuffix,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  postAgentInternalRaw,
  postAgentInternal,
  postAdminInternalRaw,
  postAdminInternal,
  postCloudController,
  deleteCloudControllerContainer,
  seedControllerWithLegacyWorkspace,
  seedCloudStorage as baseSeedCloudStorage,
  seedCloudHost as baseSeedCloudHost,
  type FrontUser,
} from '../agent-api/cloud-container-lifecycle-reliability-support.js';
import {
  CREATE_WORKING_DIRECTORY,
  HOME_DIR,
  clearWorkingDirectories,
  createWorkingDirectory,
  registerFakeController,
} from '../agent-api/working-directory-cloud-container-support.js';

export {
  adminGql,
  adminGqlRequest,
  ensureAdminLogin,
  API_URL,
  AGENT_API_BASE,
  ADMIN_GRAPHQL_URL,
  ADMIN_API_BASE,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_INTERNAL_TOKEN,
  HAS_CLOUD_CONTROLLER,
  HAS_ADMIN,
  STORAGE_ENABLED,
  createFrontUser,
  fundFrontUser,
  personalGlobalWorkspaceId,
  uniqueSuffix,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  postAgentInternalRaw,
  postAgentInternal,
  postAdminInternalRaw,
  postAdminInternal,
  postCloudController,
  deleteCloudControllerContainer,
  seedControllerWithLegacyWorkspace,
  CREATE_WORKING_DIRECTORY,
  HOME_DIR,
  clearWorkingDirectories,
  createWorkingDirectory,
  registerFakeController,
};
export type { FrontUser };

export const HAS_ADMIN_TEST = Boolean(ADMIN_GRAPHQL_URL && INTERNAL_API_TOKEN);
export const HAS_CLOUD_CONTROLLER_TEST = Boolean(
  CLOUD_CONTROLLER_URL && CLOUD_CONTROLLER_INTERNAL_TOKEN,
);
export const HAS_CONTROLLER_API = Boolean(process.env.CONTROLLER_API_URL);

export function uniqueTag(prefix: string): string {
  return `${prefix}-${uniqueSuffix()}`;
}

export async function seedCloudHost(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  return baseSeedCloudHost(db, user, overrides);
}

export async function seedCloudStorage(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  return baseSeedCloudStorage(db, user, {
    ...overrides,
    userId: user.userId,
    tenantId: user.tenantId,
  });
}

export interface SeedCloudContainerOverrides {
  _id?: string;
  name?: string;
  hostId?: string | null;
  purpose?: string;
  status?: string;
  harnessTypes?: string[];
  userId?: string | null;
  tenantId?: string | null;
  workspaceId?: string | null;
  agentGearVersion?: string | null;
  mustFailure?: boolean;
  workloadIds?: string[];
  workloadPlan?: Array<{
    workloadId: string;
    params?: Record<string, unknown>;
    implicit?: boolean;
    required?: boolean;
  }>;
  currentWorkloadName?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
  [key: string]: unknown;
}

/**
 * 直插 `cloudcontainers` 只读镜像夹具（API-CPSA3）。仅模拟写方已落库的容器事实，
 * 不替代被测接口写后状态；`_id` 与 CloudHost.containerId 对齐。
 */
export async function seedCloudContainer(
  db: mongoose.mongo.Db,
  overrides: SeedCloudContainerOverrides = {},
): Promise<string> {
  const _id = overrides._id ? oid(overrides._id) : new mongoose.Types.ObjectId();
  const now = new Date();
  const createdAt = overrides.createdAt instanceof Date ? overrides.createdAt : now;
  const updatedAt = overrides.updatedAt instanceof Date ? overrides.updatedAt : createdAt;
  const doc: Record<string, unknown> = {
    _id,
    name: overrides.name ?? `cpsa-container-${_id.toString().slice(-6)}`,
    namespace: 'zag-cloud',
    image: 'worker:test',
    hostId: overrides.hostId ?? null,
    purpose: overrides.purpose ?? 'harness',
    status: overrides.status ?? 'online',
    harnessTypes: overrides.harnessTypes ?? ['opencode'],
    userId: overrides.userId ?? null,
    tenantId: overrides.tenantId ?? null,
    workspaceId: overrides.workspaceId ?? null,
    agentGearVersion: overrides.agentGearVersion ?? null,
    mustFailure: overrides.mustFailure ?? false,
    workloadIds: (overrides.workloadIds ?? []).map((id) => oid(String(id))),
    workloadPlan: (overrides.workloadPlan ?? []).map((entry) => ({
      workloadId: oid(String(entry.workloadId)),
      params: entry.params ?? {},
      implicit: entry.implicit === true,
      required: entry.required === true,
    })),
    currentWorkloadName: overrides.currentWorkloadName ?? null,
    createdAt,
    updatedAt,
  };
  await db.collection('cloudcontainers').insertOne(doc as never);
  return _id.toString();
}

export async function readCloudContainer(
  db: mongoose.mongo.Db,
  id: string,
): Promise<Record<string, unknown> | null> {
  return db.collection('cloudcontainers').findOne({ _id: oid(id) });
}

export function snapshotDoc<T>(doc: T): unknown {
  return doc === null || doc === undefined ? doc : JSON.parse(JSON.stringify(doc));
}

export interface HarnessWorkloadFixture {
  id: string;
  created: boolean;
}

/**
 * 获取/插入 cloudworkloads 的 harness 工作负载（与既有套件同构）。
 * 仅当本次用例新插入（created=true）时才在清理阶段删除，避免删除共享数据。
 */
export async function ensureHarnessWorkloadTracked(
  db: mongoose.mongo.Db,
): Promise<HarnessWorkloadFixture> {
  const existing = await db
    .collection('cloudworkloads')
    .findOne({ harnessKey: 'opencode', workloadKind: 'harness' });
  if (existing) return { id: String(existing._id), created: false };
  const _id = new mongoose.Types.ObjectId();
  const now = new Date();
  await db.collection('cloudworkloads').insertOne({
    _id,
    name: `OpenCode-cpsa-${_id.toString().slice(-6)}`,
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
  return { id: _id.toString(), created: true };
}

export async function ensureHarnessWorkload(db: mongoose.mongo.Db): Promise<string> {
  return (await ensureHarnessWorkloadTracked(db)).id;
}

export interface CreatedControllerContainer {
  id: string;
  name: string;
  status?: string;
  purpose?: string;
  [key: string]: unknown;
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
    workloadId?: string;
    secrets?: Record<string, string>;
  },
): Promise<CreatedControllerContainer> {
  const workloadId = input.workloadId ?? (await ensureHarnessWorkload(db));
  const hostName = input.hostName ?? `cpsa-harness-${uniqueSuffix()}`;
  const body: Record<string, unknown> = {
    purpose: 'harness',
    hostId: input.hostId,
    refId: new mongoose.Types.ObjectId().toString(),
    userId: input.userId,
    tenantId: input.tenantId,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    hostName,
    harnessTypes: input.harnessTypes ?? ['opencode'],
    containerApiKeyId: new mongoose.Types.ObjectId().toString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    agentGearMinVersion: '2.17.1',
    secrets: input.secrets ?? {
      hostEndpoint: 'wss://controller-api.internal',
      hostKey: 'zag_k_cpsa_test_secret',
      modelApiKey: 'zag_sk_cpsa_test_secret',
      modelBaseUrl: 'http://admin-api:8002/v1',
      modelIds: '[]',
      modelContextLengths: '{}',
      defaultWorkspace: '/home/worker/workspace',
    },
    workloadPlan: [{ workloadId, params: {}, implicit: false, required: true }],
  };
  const res = await postCloudController('/internal/containers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`createHarnessContainerForHost failed: ${res.status} ${text}`);
  }
  const parsed = JSON.parse(text) as CreatedControllerContainer;
  if (!parsed.id || !parsed.name) {
    throw new Error(`createHarnessContainerForHost unexpected payload: ${text}`);
  }
  return parsed;
}

export async function createIdleContainer(): Promise<CreatedControllerContainer> {
  const res = await postCloudController('/internal/containers', {
    method: 'POST',
    body: JSON.stringify({ purpose: 'idle' }),
  });
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`createIdleContainer failed: ${res.status} ${text}`);
  }
  const parsed = JSON.parse(text) as CreatedControllerContainer;
  if (!parsed.id) throw new Error(`createIdleContainer unexpected payload: ${text}`);
  return parsed;
}

/** 以任意 Authorization 头（含缺失/空 `Bearer `）调用 agent-api 内部端点。 */
export function postAgentInternalWithAuthorization(
  path: string,
  authorization?: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.Authorization = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${AGENT_API_BASE}${path}`, {
    method: 'POST',
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export async function postAgentInternalAuthorized(
  path: string,
  body?: Record<string, unknown>,
  token: string | undefined = INTERNAL_API_TOKEN,
): Promise<Response> {
  return postAgentInternalRaw(path, body, token);
}

export interface FixtureCleanupInput {
  hostIds?: string[];
  controllerIds?: string[];
  controllerWorkspaceIds?: string[];
  storageIds?: string[];
  containerIds?: string[];
  workingDirectoryIds?: string[];
  workingDirectoryControllerIds?: string[];
  workloadIds?: string[];
}

function safeOid(value: string): mongoose.Types.ObjectId | null {
  return mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(value) : null;
}

/**
 * 统一清理用例生成的 Mongo 夹具。仅删除显式传入的 ID（以及按 controllerId 关联的
 * 会话/工作目录），绝不触碰共享集合中非本用例数据；清理失败不掩盖主断言。
 */
export async function cleanupFixtures(
  db: mongoose.mongo.Db,
  input: FixtureCleanupInput,
): Promise<void> {
  const hostOids = (input.hostIds ?? []).map(safeOid).filter((id): id is mongoose.Types.ObjectId => id !== null);
  const controllerOids = (input.controllerIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const workspaceOids = (input.controllerWorkspaceIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const storageOids = (input.storageIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const containerOids = (input.containerIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const workingDirOids = (input.workingDirectoryIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const workingDirControllerOids = (input.workingDirectoryControllerIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  const workloadOids = (input.workloadIds ?? [])
    .map(safeOid)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      // 清理失败不掩盖主断言
    }
  };

  if (controllerOids.length) {
    await run(() => db.collection('sessions').deleteMany({ controllerId: { $in: controllerOids } }));
    await run(() =>
      db.collection('workingdirectories').deleteMany({ controllerId: { $in: controllerOids } }),
    );
    await run(() =>
      db.collection('controllerworkspaces').deleteMany({ controllerId: { $in: controllerOids } }),
    );
    await run(() => db.collection('controllers').deleteMany({ _id: { $in: controllerOids } }));
  }
  if (workingDirControllerOids.length) {
    await run(() =>
      db.collection('workingdirectories').deleteMany({ controllerId: { $in: workingDirControllerOids } }),
    );
    await run(() =>
      db.collection('controllerworkspaces').deleteMany({ controllerId: { $in: workingDirControllerOids } }),
    );
  }
  if (workingDirOids.length) {
    await run(() => db.collection('workingdirectories').deleteMany({ _id: { $in: workingDirOids } }));
    await run(() =>
      db.collection('controllerworkspaces').deleteMany({ _id: { $in: workingDirOids } }),
    );
  }
  if (workspaceOids.length) {
    await run(() =>
      db.collection('controllerworkspaces').deleteMany({ _id: { $in: workspaceOids } }),
    );
  }
  if (hostOids.length) {
    await run(() => db.collection('cloudhosts').deleteMany({ _id: { $in: hostOids } }));
  }
  if (storageOids.length) {
    await run(() => db.collection('cloudstorages').deleteMany({ _id: { $in: storageOids } }));
  }
  if (containerOids.length) {
    await run(() => db.collection('cloudcontainers').deleteMany({ _id: { $in: containerOids } }));
    await run(() =>
      db.collection('cloudcontainersecrets').deleteMany({
        containerId: { $in: containerOids.map((id) => id.toString()) },
      }),
    );
    await run(() =>
      db.collection('cloudworkloadlogs').deleteMany({ containerId: { $in: containerOids } }),
    );
  }
  if (workloadOids.length) {
    await run(() => db.collection('cloudworkloads').deleteMany({ _id: { $in: workloadOids } }));
  }
}

export async function cleanupCreatedControllerContainers(ids: string[]): Promise<void> {
  for (const id of ids) {
    if (!id) continue;
    await deleteCloudControllerContainer(id).catch(() => undefined);
  }
}
