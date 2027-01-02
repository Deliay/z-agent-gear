import {
  HAS_MONGO,
  HARNESS_ENABLED,
  adminGql,
  adminCreateWorkload,
  cleanupHistoricCloudHost,
  createFrontUser,
  createFundedFrontUser,
  ensureAdminLogin,
  findBuiltInContainers,
  getDb,
  getDefaultSpecId,
  gql,
  gqlData,
  personalGlobalWorkspaceId,
  seedHistoricCloudHost,
  setContainerVisibility,
  stopAndDeleteHost,
  uniqueSuffix,
  type BuiltInContainerDoc,
  type FrontUser,
} from './cloud-host-container-selection-support.js';

/**
 * 云容器基础镜像展示与工作负载依赖读模型（Issue #974）API 集成测试夹具与 helper。
 *
 * Spec：docs/engineering/plan/20270102-feat-cloud-host-image-display-and-dependency-api-spec.md
 * 被测面仅 `servers/agent-api` 的 `cloudHostWorkloadCatalog` / `cloudHostWorkloads` /
 * `createCloudHost` / `myCloudHosts` / `controllers.cloudHost`。
 * 纪律：正常业务结果一律经 GraphQL 真实路径产生；仅内置镜像可见性、历史无快照行与
 * 自定义镜像改名允许受控修改，所有临时状态必须 `try/finally` / `afterAll` 恢复。
 */

export {
  HAS_MONGO,
  HARNESS_ENABLED,
  adminGql,
  cleanupHistoricCloudHost,
  createFrontUser,
  createFundedFrontUser,
  ensureAdminLogin,
  findBuiltInContainers,
  getDb,
  getDefaultSpecId,
  gql,
  gqlData,
  personalGlobalWorkspaceId,
  seedHistoricCloudHost,
  setContainerVisibility,
  stopAndDeleteHost,
  uniqueSuffix,
  type BuiltInContainerDoc,
  type FrontUser,
};

export const CLOUD_HOST_WORKLOAD_CATALOG_QUERY = `
  query Catalog($containerKey: String) {
    cloudHostWorkloadCatalog(containerKey: $containerKey) {
      workloadId
      name
      displayName
      workloadKind
      containerKey
      dependsOnWorkloadIds
      dependsOnWorkloads { workloadId name displayName workloadKind }
    }
  }
`;

export const CLOUD_HOST_WORKLOADS_QUERY = `
  query RuntimeWorkloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId
      name
      displayName
      workloadKind
      containerKey
      dependsOnWorkloadIds
      dependsOnWorkloads { workloadId name displayName workloadKind }
    }
  }
`;

export const CREATE_HOST_MUTATION = `
  mutation CreateCloudHost($input: CreateCloudHostInput!) {
    createCloudHost(input: $input) {
      id
      name
      controllerId
      status
      containerKey
      containerDisplayName
    }
  }
`;

export const MY_HOSTS_QUERY = `
  query MyHosts {
    myCloudHosts { id name status containerKey containerDisplayName }
  }
`;

export const CONTROLLERS_QUERY = `
  query Controllers {
    controllers {
      id
      name
      type
      status
      cloudHost { id containerKey containerDisplayName }
    }
  }
`;

export const UPDATE_WORKLOAD_MUTATION = `
  mutation UpdateWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) {
      id
      name
      displayName
      workloadKind
      containerKey
      containerImage
      visibility
      visibleTenantIds
    }
  }
`;

export const DELETE_WORKLOAD_MUTATION = `
  mutation DeleteWorkload($id: ID!) {
    adminDeleteCloudWorkload(id: $id)
  }
`;

export interface WorkloadDependencyView {
  workloadId: string;
  name: string;
  displayName: string;
  workloadKind: string;
}

export interface WorkloadItemView {
  workloadId: string;
  name: string;
  displayName: string;
  workloadKind: string;
  containerKey?: string | null;
  dependsOnWorkloadIds: string[];
  dependsOnWorkloads: WorkloadDependencyView[];
}

export interface CloudHostSnapshot {
  id: string;
  name: string;
  controllerId: string;
  status: string;
  containerKey: string;
  containerDisplayName: string;
}

export interface UpdatedWorkloadView {
  id: string;
  name: string;
  displayName: string;
  workloadKind: string;
  containerKey: string | null;
  containerImage: string | null;
  visibility: string;
  visibleTenantIds: string[];
}

export async function updateWorkload(
  adminToken: string,
  id: string,
  input: Record<string, unknown>,
): Promise<UpdatedWorkloadView> {
  const res = await adminGql<{ adminUpdateCloudWorkload: UpdatedWorkloadView }>(
    UPDATE_WORKLOAD_MUTATION,
    { id, input },
    adminToken,
  );
  if (res.errors?.length) {
    throw new Error(`adminUpdateCloudWorkload failed: ${JSON.stringify(res.errors)}`);
  }
  return res.data!.adminUpdateCloudWorkload;
}

export async function deleteWorkload(adminToken: string, id: string): Promise<boolean> {
  const res = await adminGql<{ adminDeleteCloudWorkload: boolean }>(
    DELETE_WORKLOAD_MUTATION,
    { id },
    adminToken,
  );
  if (res.errors?.length) {
    throw new Error(`adminDeleteCloudWorkload failed: ${JSON.stringify(res.errors)}`);
  }
  return Boolean(res.data?.adminDeleteCloudWorkload);
}

function shortSuffix(suffix: string): string {
  return suffix.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8) || 'x';
}

export interface CreateStandardWorkloadInput {
  name: string;
  dependsOnWorkloadIds?: string[];
  visibility?: 'PUBLIC' | 'HIDDEN';
  visibleTenantIds?: string[];
}

export async function createStandardWorkload(
  adminToken: string,
  createdWorkloadIds: string[],
  input: CreateStandardWorkloadInput,
): Promise<string> {
  // admin-api 约束：STANDARD 不得携带 harness config（含 displayName），展示名回退 name。
  const created = await adminCreateWorkload(adminToken, {
    name: input.name,
    workloadKind: 'STANDARD',
    initScript: 'echo ok',
    dependsOnWorkloadIds: input.dependsOnWorkloadIds ?? [],
    visibility: input.visibility ?? 'PUBLIC',
    visibleTenantIds: input.visibleTenantIds ?? [],
  });
  createdWorkloadIds.push(created.id);
  return created.id;
}

export interface CreateHarnessWorkloadInput {
  name: string;
  harnessKey: string;
  displayName: string;
  dependsOnWorkloadIds?: string[];
  visibility?: 'PUBLIC' | 'HIDDEN';
  visibleTenantIds?: string[];
}

export async function createHarnessWorkload(
  adminToken: string,
  createdWorkloadIds: string[],
  input: CreateHarnessWorkloadInput,
): Promise<string> {
  const created = await adminCreateWorkload(adminToken, {
    name: input.name,
    displayName: input.displayName,
    workloadKind: 'HARNESS',
    harnessKey: input.harnessKey,
    acpCommand: 'qa-acp',
    acpArgs: [],
    initScript: 'echo ok',
    dependsOnWorkloadIds: input.dependsOnWorkloadIds ?? [],
    visibility: input.visibility ?? 'PUBLIC',
    visibleTenantIds: input.visibleTenantIds ?? [],
  });
  createdWorkloadIds.push(created.id);
  return created.id;
}

export interface CreateContainerWorkloadInput {
  containerKey: string;
  displayName: string;
  containerImage: string;
  visibility?: 'PUBLIC' | 'HIDDEN';
  visibleTenantIds?: string[];
  name?: string;
}

export async function createContainerWorkload(
  adminToken: string,
  createdWorkloadIds: string[],
  input: CreateContainerWorkloadInput,
): Promise<string> {
  const created = await adminCreateWorkload(adminToken, {
    name: input.name ?? `cs-c-${shortSuffix(input.containerKey)}`.slice(0, 64),
    displayName: input.displayName,
    workloadKind: 'CONTAINER',
    containerKey: input.containerKey,
    containerImage: input.containerImage,
    visibility: input.visibility ?? 'PUBLIC',
    visibleTenantIds: input.visibleTenantIds ?? [],
  });
  createdWorkloadIds.push(created.id);
  return created.id;
}

export function normalizeVisibility(raw: unknown): 'PUBLIC' | 'HIDDEN' {
  return String(raw ?? 'public').trim().toLowerCase() === 'hidden' ? 'HIDDEN' : 'PUBLIC';
}

export function builtInOriginalVisibility(doc: BuiltInContainerDoc): {
  visibility: 'PUBLIC' | 'HIDDEN';
  visibleTenantIds: string[];
  containerKey: string;
} {
  return {
    visibility: normalizeVisibility(doc.visibility),
    visibleTenantIds: Array.isArray(doc.visibleTenantIds)
      ? doc.visibleTenantIds.map(String)
      : [],
    containerKey: doc.containerKey,
  };
}
