import mongoose from 'mongoose';
import {
  HAS_MONGO,
  createFrontUser,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  oid,
  personalGlobalWorkspaceId,
  uniqueSuffix,
  type FrontUser,
  type GqlRawResult,
} from './cloud-host-list-query-performance-support.js';
import { seedControllerWithLegacyWorkspace } from './cloud-container-lifecycle-reliability-support.js';
import {
  cleanupFixtures,
  seedGithubAccountFixture,
} from './cloud-host-destroy-timeout-and-setup-race-support.js';
import { adminGql, ensureAdminLogin } from '../admin-api/helpers.js';

export {
  HAS_MONGO,
  createFrontUser,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  oid,
  personalGlobalWorkspaceId,
  uniqueSuffix,
  cleanupFixtures,
  seedGithubAccountFixture,
  adminGql,
  ensureAdminLogin,
};
export type { FrontUser, GqlRawResult };

export const HARNESS_ENABLED = process.env.HARNESS_ENABLED === 'true';
export const SHOULD_RUN = HARNESS_ENABLED && HAS_MONGO;

export const ERR_WORKLOAD_NOT_INSTALLABLE = '工作负载不存在或不支持安装';
export function errIncompatible(workloadName: string): string {
  return `workload is incompatible with selected container: ${workloadName}`;
}

export const NIXOS_CONTAINER_KEY = 'nixos-container';
export const UBUNTU_CONTAINER_KEY = 'ubuntu-container';

export interface NpfHostFixture {
  hostId: string;
  hostObjectId: mongoose.Types.ObjectId;
  controllerId: string;
  workspaceId: string;
  cleanup: () => Promise<void>;
}

/**
 * 受控 DB 夹具：云容器 host + controller + 历史 controllerworkspaces 行。
 * 仅夹具使用受控 DB 直写；容器/工作负载/setup 结果均经真实 GraphQL 路径产生。
 */
export async function seedNpfHost(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  options: {
    containerKey?: string | null;
    githubAccountId?: string | null;
    status?: string;
    name?: string;
  } = {},
): Promise<NpfHostFixture> {
  const workspace = await seedControllerWithLegacyWorkspace(db, user, {
    path: '/home/worker/workspace',
  });
  const hostId = new mongoose.Types.ObjectId();
  const resourceWorkspaceId = await personalGlobalWorkspaceId(db, user.userId);
  await db
    .collection('controllers')
    .updateOne(
      { _id: oid(workspace.controllerId) },
      { $set: { workspaceId: oid(resourceWorkspaceId) } },
    );
  const now = new Date();
  const containerKey =
    options.containerKey === undefined ? NIXOS_CONTAINER_KEY : options.containerKey;
  const doc: Record<string, unknown> = {
    _id: hostId,
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    name: options.name ?? `npf-host-${hostId.toString().slice(-6)}-${uniqueSuffix()}`,
    harnessKeys: ['opencode'],
    harnessTypes: ['OPENCODE'],
    status: options.status ?? 'RUNNING',
    controllerId: oid(workspace.controllerId),
    keyId: oid(workspace.keyId),
    workingDirectoryId: oid(workspace.workspaceId),
    workspaceId: oid(workspace.workspaceId),
    resourceWorkspaceId,
    containerId: new mongoose.Types.ObjectId().toString(),
    storageId: null,
    defaultSessionId: null,
    githubAccountId: options.githubAccountId ? oid(options.githubAccountId) : null,
    createDefaultSession: false,
    startedAt: now,
    readyAt: options.status && options.status !== 'RUNNING' ? null : now,
    stoppedAt: null,
    failureReason: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  if (containerKey !== undefined) doc.containerKey = containerKey;
  await db.collection('cloudhosts').insertOne(doc as never);
  return {
    hostId: hostId.toString(),
    hostObjectId: hostId,
    controllerId: workspace.controllerId,
    workspaceId: workspace.workspaceId,
    cleanup: async () => {
      await cleanupFixtures(db, {
        hostIds: [hostId.toString()],
        controllerIds: [workspace.controllerId],
        workspaceIds: [workspace.workspaceId],
      });
    },
  };
}

export const ADMIN_CREATE_WORKLOAD = `
  mutation AdminCreateCloudWorkload($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) {
      id name displayName workloadKind isPreset
      containerKey containerImage harnessKey visibility visibleTenantIds
      paramSchema { key label type options defaultValue }
      dependsOnWorkloadIds initScript
    }
  }
`;

export const ADMIN_DELETE_WORKLOAD = `
  mutation AdminDeleteCloudWorkload($id: ID!) {
    adminDeleteCloudWorkload(id: $id)
  }
`;

export interface NpfWorkload {
  id: string;
  name: string;
  displayName: string;
  workloadKind: string;
  isPreset: boolean;
  containerKey: string | null;
  containerImage: string | null;
  harnessKey: string | null;
  visibility: string;
  visibleTenantIds: string[];
  paramSchema: Array<Record<string, unknown>>;
  dependsOnWorkloadIds: string[];
  initScript: string | null;
}

export async function createNpfWorkload(
  token: string,
  input: Record<string, unknown>,
): Promise<NpfWorkload> {
  const res = await adminGql<{ adminCreateCloudWorkload: NpfWorkload }>(
    ADMIN_CREATE_WORKLOAD,
    { input },
    token,
  );
  if (res.errors?.length || !res.data?.adminCreateCloudWorkload) {
    throw new Error(
      `createNpfWorkload(${String(input.name)}) failed: ${JSON.stringify(res.errors ?? res.data)}`,
    );
  }
  return res.data.adminCreateCloudWorkload;
}

export async function deleteNpfWorkload(token: string, id: string): Promise<void> {
  await adminGql(ADMIN_DELETE_WORKLOAD, { id }, token).catch(() => undefined);
}

export async function cleanupNpfWorkloads(token: string, ids: string[]): Promise<void> {
  for (const id of [...ids].reverse()) await deleteNpfWorkload(token, id);
}

export async function getPresetDoc(
  db: mongoose.mongo.Db,
  presetKey: string,
): Promise<Record<string, unknown> | null> {
  return db.collection('cloudworkloads').findOne({ presetKey });
}

export async function getNixosPresetIds(db: mongoose.mongo.Db): Promise<{
  githubNixosId: string;
  githubPresetId: string;
  nixosContainerId: string;
  ubuntuContainerId: string;
}> {
  const [githubNixos, github, nixos, ubuntu] = await Promise.all([
    getPresetDoc(db, 'github-nixos'),
    getPresetDoc(db, 'github'),
    getPresetDoc(db, 'nixos-container'),
    getPresetDoc(db, 'ubuntu-container'),
  ]);
  if (!githubNixos || !github || !nixos || !ubuntu) {
    throw new Error('expected built-in github/nixos-container presets in cloudworkloads');
  }
  return {
    githubNixosId: String(githubNixos._id),
    githubPresetId: String(github._id),
    nixosContainerId: String(nixos._id),
    ubuntuContainerId: String(ubuntu._id),
  };
}

export async function baselineSideEffects(db: mongoose.mongo.Db, hostId: string, controllerId: string) {
  const hostOid = oid(hostId);
  const controllerOid = oid(controllerId);
  const [host, operations, bindings, containers] = await Promise.all([
    db.collection('cloudhosts').findOne({ _id: hostOid }),
    db.collection('cloud_host_setup_operations').countDocuments({ controllerId: controllerOid }),
    db.collection('cloud_host_github_bindings').countDocuments({ controllerId: controllerOid }),
    db.collection('cloudcontainers').countDocuments({ hostId }),
  ]);
  return {
    githubAccountId: host?.githubAccountId ? String(host.githubAccountId) : null,
    operations,
    bindings,
    containers,
  };
}
