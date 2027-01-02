import mongoose from 'mongoose';
import { createFrontUser as baseCreateFrontUser, type FrontUser } from '../support/front-users.js';
import { fundFrontUser as baseFundFrontUser } from './funding.js';
import { adminGql, ensureAdminLogin } from '../admin-api/helpers.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

/**
 * 云容器基础镜像选择修复（Issue #970）API 集成测试夹具与 helper。
 *
 * 被测面：agent-api `cloudHostCapabilities` / `createCloudHost` / 云容器读取与
 * `cloudhosts` / `cloudcontainers` 落库结果。
 * 纪律：正常业务结果一律经 GraphQL 真实路径产生；仅内置镜像可见性、未播种模拟与
 * 历史云容器行允许受控 DB/admin 修改，所有临时状态必须在 `try/finally` 恢复。
 */

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const HAS_MONGO = Boolean(process.env.MONGODB_URI);
export const HARNESS_ENABLED = process.env.HARNESS_ENABLED === 'true';

export {
  baseCreateFrontUser as createFrontUser,
  baseFundFrontUser as fundFrontUser,
  adminGql,
  ensureAdminLogin,
  personalGlobalWorkspaceId,
};
export type { FrontUser };

export interface GqlResult<T = any> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<GqlResult<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  return (await res.json()) as GqlResult<T>;
}

export async function gqlData<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<T> {
  const result = await gql<T>(query, variables, token);
  if (result.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(result.errors)}`);
  }
  return result.data as T;
}

export async function getDb(): Promise<mongoose.mongo.Db> {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGODB_URI);
  return mongoose.connection.db!;
}

export const CAPABILITIES_QUERY = `
  query Caps {
    cloudHostCapabilities {
      enabled
      supportedHarnesses
      harnessOptions { harnessKey displayName source available containerKey }
      containerOptions { workloadId containerKey displayName isPreset isDefault }
    }
  }
`;

export const SPECS_QUERY = `query { cloudHostSpecs { id name unlimited } }`;

export const CREATE_HOST_MUTATION = `
  mutation CreateCloudHost($input: CreateCloudHostInput!) {
    createCloudHost(input: $input) {
      id
      name
      status
      containerKey
      containerDisplayName
      harnessKeys
    }
  }
`;

export const MY_HOSTS_QUERY = `
  query MyHosts {
    myCloudHosts { id name status containerKey containerDisplayName harnessKeys }
  }
`;

export const CONTROLLERS_QUERY = `query { controllers { id name type status } }`;
export const CONTROLLER_KEYS_QUERY = `query { controllerKeys { id name type keyPrefix } }`;
export const INVOICES_QUERY = `
  query {
    myBillingInvoices(page: 1, pageSize: 100) {
      id type amount refType refId description
    }
  }
`;
export const QUOTE_QUERY = `query { cloudHostBillingQuote { availableBalance } }`;
export const STOP_HOST_MUTATION = `mutation Stop($id: ID!) { stopCloudHost(id: $id, force: true) { id status } }`;
export const DELETE_HOST_MUTATION = `mutation Delete($id: ID!) { deleteCloudHost(id: $id) }`;

export const CREATE_WORKLOAD_MUTATION = `
  mutation CreateWorkload($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) {
      id name displayName workloadKind containerKey containerImage harnessKey visibility visibleTenantIds
    }
  }
`;
export const UPDATE_WORKLOAD_MUTATION = `
  mutation UpdateWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) {
      id visibility visibleTenantIds
    }
  }
`;
export const DELETE_WORKLOAD_MUTATION = `mutation DeleteWorkload($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

export interface BuiltInContainerDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  displayName: string;
  containerKey: string;
  containerImage: string;
  visibility?: string;
  visibleTenantIds?: unknown[];
}

export interface BuiltInContainerCapture {
  ubuntu: BuiltInContainerDoc;
  nixos: BuiltInContainerDoc;
  original: {
    ubuntu: { visibility: string; visibleTenantIds: string[]; containerKey: string };
    nixos: { visibility: string; visibleTenantIds: string[]; containerKey: string };
  };
}

export async function findBuiltInContainers(db: mongoose.mongo.Db): Promise<{
  ubuntu: BuiltInContainerDoc;
  nixos: BuiltInContainerDoc;
}> {
  const ubuntu = (await db
    .collection('cloudworkloads')
    .findOne({ workloadKind: 'container', containerKey: 'ubuntu-container' })) as BuiltInContainerDoc | null;
  const nixos = (await db
    .collection('cloudworkloads')
    .findOne({ workloadKind: 'container', containerKey: 'nixos-container' })) as BuiltInContainerDoc | null;
  if (!ubuntu) throw new Error('built-in ubuntu-container workload not seeded');
  if (!nixos) throw new Error('built-in nixos-container workload not seeded');
  return { ubuntu, nixos };
}

export async function adminUpdateWorkload(
  adminToken: string,
  id: string,
  input: Record<string, unknown>,
): Promise<{ id: string; visibility: string; visibleTenantIds: string[] }> {
  const res = await adminGql<{
    adminUpdateCloudWorkload: { id: string; visibility: string; visibleTenantIds: string[] };
  }>(UPDATE_WORKLOAD_MUTATION, { id, input }, adminToken);
  if (res.errors?.length) {
    throw new Error(`adminUpdateCloudWorkload failed: ${JSON.stringify(res.errors)}`);
  }
  return res.data!.adminUpdateCloudWorkload;
}

export async function adminCreateWorkload(
  adminToken: string,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const res = await adminGql<{ adminCreateCloudWorkload: { id: string } }>(
    CREATE_WORKLOAD_MUTATION,
    { input },
    adminToken,
  );
  if (res.errors?.length) {
    throw new Error(`adminCreateCloudWorkload failed: ${JSON.stringify(res.errors)}`);
  }
  return res.data!.adminCreateCloudWorkload;
}

export async function adminDeleteWorkload(adminToken: string, id: string): Promise<void> {
  await adminGql(DELETE_WORKLOAD_MUTATION, { id }, adminToken).catch(() => undefined);
}

export async function setContainerVisibility(
  adminToken: string,
  workloadId: string,
  visibility: 'PUBLIC' | 'HIDDEN',
  visibleTenantIds: string[] = [],
): Promise<void> {
  await adminUpdateWorkload(adminToken, workloadId, { visibility, visibleTenantIds });
}

export async function getDefaultSpecId(token: string): Promise<string> {
  const data = await gqlData<{ cloudHostSpecs: Array<{ id: string }> }>(SPECS_QUERY, undefined, token);
  const specId = data.cloudHostSpecs[0]?.id;
  if (!specId) throw new Error('no visible cloudHostSpecs for test tenant');
  return specId;
}

export async function stopAndDeleteHost(token: string, hostId: string): Promise<void> {
  if (!hostId) return;
  await gql(STOP_HOST_MUTATION, { id: hostId }, token).catch(() => undefined);
  await gql(DELETE_HOST_MUTATION, { id: hostId }, token).catch(() => undefined);
}

export interface UserInvoice {
  id: string;
  type: string;
  amount: number;
  refType?: string | null;
  refId?: string | null;
  description?: string | null;
}

export interface UserSideEffectsSnapshot {
  hostIds: string[];
  invoices: UserInvoice[];
  controllerIds: string[];
  cloudControllerIds: string[];
  controllerKeys: Array<{ id: string; type?: string | null }>;
  availableBalance: number | null;
  db: {
    cloudHosts: number;
    controllers: number;
    controllerKeys: number;
    invoiceTotal: number;
    invoiceChargeCloudHost: number;
    invoiceAdjustCloudHost: number;
    cloudContainersTotal: number;
  };
}

async function findBillingAccountId(
  db: mongoose.mongo.Db,
  tenantId: string,
): Promise<mongoose.Types.ObjectId | null> {
  const account = await db
    .collection('billingaccounts')
    .findOne({ ownerType: 'tenant', ownerId: tenantId });
  return (account?._id as mongoose.Types.ObjectId | undefined) ?? null;
}

/**
 * 捕获用户级可观察副作用基线：GraphQL 视角（hosts/invoices/controllers/keys/余额）
 * 与 DB 权威计数（userId 统一转 ObjectId；billinginvoices 经 billingaccounts._id 关联）。
 */
export async function snapshotUserSideEffects(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  token: string,
): Promise<UserSideEffectsSnapshot> {
  const [hostsRes, invoicesRes, controllersRes, keysRes, quoteRes] = await Promise.all([
    gql<{ myCloudHosts: Array<{ id: string }> }>(MY_HOSTS_QUERY, undefined, token),
    gql<{ myBillingInvoices: UserInvoice[] }>(INVOICES_QUERY, undefined, token),
    gql<{ controllers: Array<{ id: string; type?: string }> }>(CONTROLLERS_QUERY, undefined, token),
    gql<{ controllerKeys: Array<{ id: string; type?: string }> }>(
      CONTROLLER_KEYS_QUERY,
      undefined,
      token,
    ),
    gql<{ cloudHostBillingQuote: { availableBalance: number | null } }>(
      QUOTE_QUERY,
      undefined,
      token,
    ),
  ]);
  for (const [label, res] of [
    ['myCloudHosts', hostsRes],
    ['myBillingInvoices', invoicesRes],
    ['controllers', controllersRes],
    ['controllerKeys', keysRes],
    ['cloudHostBillingQuote', quoteRes],
  ] as const) {
    if (res.errors?.length) {
      throw new Error(`snapshot ${label} failed: ${JSON.stringify(res.errors)}`);
    }
  }

  const userIdObj = new mongoose.Types.ObjectId(user.userId);
  const accountId = await findBillingAccountId(db, user.tenantId);
  const invoiceFilter = accountId ? { accountId } : null;
  const [cloudHosts, controllersDb, controllerKeysDb, invoiceTotal, invoiceChargeCloudHost, invoiceAdjustCloudHost, cloudContainersTotal] =
    await Promise.all([
      db.collection('cloudhosts').countDocuments({ userId: userIdObj }),
      db.collection('controllers').countDocuments({ userId: userIdObj }),
      db.collection('controllerkeys').countDocuments({ userId: userIdObj }),
      invoiceFilter
        ? db.collection('billinginvoices').countDocuments(invoiceFilter)
        : Promise.resolve(0),
      invoiceFilter
        ? db.collection('billinginvoices').countDocuments({
            ...invoiceFilter,
            type: 'charge',
            refType: 'cloud_host',
          })
        : Promise.resolve(0),
      invoiceFilter
        ? db.collection('billinginvoices').countDocuments({
            ...invoiceFilter,
            type: 'adjust',
            refType: 'cloud_host',
          })
        : Promise.resolve(0),
      db.collection('cloudcontainers').countDocuments({ userId: user.userId }),
    ]);

  const controllers = controllersRes.data?.controllers ?? [];
  return {
    hostIds: (hostsRes.data?.myCloudHosts ?? []).map((item) => item.id ?? ''),
    invoices: invoicesRes.data?.myBillingInvoices ?? [],
    controllerIds: controllers.map((item) => item.id ?? ''),
    cloudControllerIds: controllers
      .filter((item) => item.type === 'cloud')
      .map((item) => item.id ?? ''),
    controllerKeys: (keysRes.data?.controllerKeys ?? []).map((item) => ({
      id: item.id ?? '',
      type: item.type ?? null,
    })),
    availableBalance: quoteRes.data?.cloudHostBillingQuote?.availableBalance ?? null,
    db: {
      cloudHosts,
      controllers: controllersDb,
      controllerKeys: controllerKeysDb,
      invoiceTotal,
      invoiceChargeCloudHost,
      invoiceAdjustCloudHost,
      cloudContainersTotal,
    },
  };
}

export async function getBillingAccountId(
  db: mongoose.mongo.Db,
  tenantId: string,
): Promise<mongoose.Types.ObjectId> {
  const accountId = await findBillingAccountId(db, tenantId);
  if (!accountId) throw new Error(`billing account not found for tenant ${tenantId}`);
  return accountId;
}

export async function seedHistoricCloudHost(
  db: mongoose.mongo.Db,
  user: Pick<FrontUser, 'userId' | 'tenantId'>,
  overrides: Record<string, unknown> = {},
): Promise<mongoose.Types.ObjectId> {
  const _id = (overrides._id as mongoose.Types.ObjectId | undefined) ?? new mongoose.Types.ObjectId();
  const now = new Date();
  const resourceWorkspaceId =
    (overrides.resourceWorkspaceId as mongoose.Types.ObjectId | undefined) ??
    (await personalGlobalWorkspaceId(db, user.userId));
  const doc: Record<string, unknown> = {
    _id,
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId: new mongoose.Types.ObjectId(user.tenantId),
    name: `host-hist-${_id.toString().slice(-6)}`,
    harnessKeys: [],
    harnessTypes: [],
    status: 'STOPPED',
    controllerId: new mongoose.Types.ObjectId(),
    keyId: new mongoose.Types.ObjectId(),
    resourceWorkspaceId,
    deletedAt: null,
    createDefaultSession: false,
    startedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await db.collection('cloudhosts').insertOne(doc as never);
  return _id;
}

export async function cleanupHistoricCloudHost(
  db: mongoose.mongo.Db,
  ids: mongoose.Types.ObjectId[],
): Promise<void> {
  if (ids.length === 0) return;
  await db.collection('cloudhosts').deleteMany({ _id: { $in: ids } });
}

export async function createFundedFrontUser(): Promise<FrontUser> {
  const user = await baseCreateFrontUser();
  await baseFundFrontUser(user.userId, user.username);
  return user;
}
