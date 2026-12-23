import type mongoose from 'mongoose';
import {
  HAS_INTERNAL_TOKEN,
  HAS_MONGO,
  HAS_REDIS,
  STORAGE_ENABLED,
  createFrontUser,
  createTeamWorkspaceFixture,
  deleteCloudHostSpec,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  oid,
  seedCloudHost,
  seedCloudHostSpec,
  seedCloudStorage,
  seedController,
  seedSession,
  seedWorkingDirectory,
  sleep,
  uniqueSuffix,
  waitFor,
  closeMongo,
  type FrontUser,
} from './cloud-host-list-query-performance-support.js';

export {
  HAS_INTERNAL_TOKEN,
  HAS_MONGO,
  HAS_REDIS,
  STORAGE_ENABLED,
  createFrontUser,
  createTeamWorkspaceFixture,
  deleteCloudHostSpec,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  oid,
  seedCloudHost,
  seedCloudHostSpec,
  seedCloudStorage,
  seedController,
  seedSession,
  seedWorkingDirectory,
  sleep,
  uniqueSuffix,
  waitFor,
  closeMongo,
  type FrontUser,
};

/** 直插 `cloud_host_setup_operations` 夹具（API-UIR2）。 */
export async function seedSetupOperation(
  db: mongoose.mongo.Db,
  input: {
    userId: string;
    tenantId: string;
    controllerId: string;
    hostId: string;
    kind?: 'githubSetup' | 'installWorkload';
    status?: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
    steps?: Array<{ key: string; status: string; detail?: string | null }>;
    sessionId?: string | null;
    error?: string | null;
    createdAt?: Date;
    updatedAt?: Date;
  },
): Promise<string> {
  const _id = oid();
  const now = new Date();
  await db.collection('cloud_host_setup_operations').insertOne({
    _id,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    controllerId: oid(input.controllerId),
    hostId: oid(input.hostId),
    kind: input.kind ?? 'githubSetup',
    status: input.status ?? 'FAILED',
    workloadId: null,
    installParams: {},
    accountId: null,
    repoFullName: null,
    targetPath: null,
    setupWorkloadIds: [],
    steps: input.steps ?? [],
    batchId: null,
    containerId: null,
    sessionId: input.sessionId ? oid(input.sessionId) : null,
    error: input.error ?? null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  } as never);
  return _id.toString();
}

/**
 * 为云容器直插工作目录归属（`workingdirectories`，按需可写旧集合 `controllerworkspaces`）。
 * 返回工作目录 id，供 `seedCloudHost({ workingDirectoryId })` 使用。
 */
export async function seedControllerWorkspace(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  input: {
    controllerId: string;
    path?: string;
    legacyOnly?: boolean;
  },
): Promise<string> {
  const path = input.path ?? `/work/ui-refresh-${uniqueSuffix()}`;
  return seedWorkingDirectory(db, user, {
    controllerId: input.controllerId,
    path,
    legacyOnly: input.legacyOnly,
  });
}

/** 直插活动会话夹具（默认 `status:'running'`，API-UIR4）。 */
export async function seedActiveSession(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  input: {
    controllerId: string;
    hostId?: string;
    workspaceId?: string;
    title?: string;
    acpServerType?: string;
    status?: string;
  },
): Promise<string> {
  return seedSession(db, user, {
    controllerId: input.controllerId,
    workspaceId: input.workspaceId,
    title: input.title ?? `ui-refresh-session-${uniqueSuffix()}`,
    acpServerType: input.acpServerType ?? 'opencode',
    status: input.status ?? 'running',
  });
}

export async function readCloudStorageDoc(
  db: mongoose.mongo.Db,
  id: string,
): Promise<Record<string, any> | null> {
  return (await db.collection('cloudstorages').findOne({ _id: oid(id) })) as Record<string, any> | null;
}

/** 仅用于夹具准备 / API-UIR6 的「状态更新后再次读取」模拟。 */
export async function updateCloudStorageStatus(
  db: mongoose.mongo.Db,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await db.collection('cloudstorages').updateOne({ _id: oid(id) }, { $set: patch });
}

/**
 * 统一清理本套件直插夹具（按集合外键顺序）。
 * 清理失败写出可读上下文但不掩盖用例断言失败。
 */
export async function cleanupUiRefreshFixture(
  db: mongoose.mongo.Db,
  ids: Partial<Record<string, string[]>>,
): Promise<void> {
  const order = [
    'cloud_host_setup_operations',
    'sessions',
    'cloudstorages',
    'cloudhosts',
    'controllers',
    'controllerworkspaces',
    'workingdirectories',
    'cloudhostspecs',
    'cloudcontainers',
  ];
  const collections = [...order, ...Object.keys(ids).filter((name) => !order.includes(name))];
  const failures: string[] = [];
  for (const collection of collections) {
    const raw = ids[collection] ?? [];
    const unique = [...new Set(raw.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) continue;
    try {
      await db.collection(collection).deleteMany({
        _id: { $in: unique.map((id) => oid(id)) },
      });
    } catch (err) {
      failures.push(`${collection}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0) {
    process.stderr.write(`cleanupUiRefreshFixture failures: ${failures.join('; ')}\n`);
  }
}
