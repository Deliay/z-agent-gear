import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';
import { adminGql, ensureAdminLogin } from '../admin-api/helpers.js';

/**
 * 前台 Harness 可见性与会话放宽（AGENT-CAP / AGENT-CREATE / AGENT-WL / AGENT-SESSION 节选）。
 *
 * 契约：`contracts/cloud-host.graphql`、`contracts/agent-session.graphql`
 * 红线：不可见 Harness/负载不出现在目录、创建被服务端拒绝且零新增；错误文案逐字。
 */
const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const HAS_MONGO = Boolean(process.env.MONGODB_URI);
const HARNESS_ENABLED = process.env.HARNESS_ENABLED === 'true';

const CREATE_WORKLOAD = `
  mutation Create($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) { id harnessKey visibility }
  }
`;
const DELETE_WORKLOAD = `mutation Delete($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

const CAPABILITIES = `
  query Caps {
    cloudHostCapabilities {
      enabled
      supportedHarnesses
      harnessOptions { harnessKey displayName source available }
    }
  }
`;

const CATALOG = `
  query Catalog {
    cloudHostWorkloadCatalog { workloadId name displayName workloadKind harnessKey }
  }
`;

const CREATE_HOST = `
  mutation CreateHost($input: CreateCloudHostInput!) {
    createCloudHost(input: $input) { id harnessKeys }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { id acpServerType }
  }
`;

function gql(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  }).then((res) => res.json() as Promise<{ data?: any; errors?: Array<{ message: string }> }>);
}

describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)('Harness workload visibility API (AGENT)', () => {
  let adminToken = '';
  const createdWorkloadIds: string[] = [];
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    adminToken = await ensureAdminLogin();
  }, 30_000);

  afterAll(async () => {
    for (const id of createdWorkloadIds) {
      await adminGql(DELETE_WORKLOAD, { id }, adminToken);
    }
  }, 30_000);

  async function createWorkload(input: Record<string, unknown>): Promise<string> {
    const res = await adminGql<{ adminCreateCloudWorkload: { id: string } }>(
      CREATE_WORKLOAD,
      { input },
      adminToken,
    );
    expect(res.errors).toBeUndefined();
    const id = res.data!.adminCreateCloudWorkload.id;
    createdWorkloadIds.push(id);
    return id;
  }

  it('AGENT-CAP1/2: 能力列表按租户过滤 public/hidden', async () => {
    const publicKey = `pub_agent_${suffix}`;
    const hiddenKey = `hidden_agent_${suffix}`;
    await createWorkload({
      name: `pub-agent-wl-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: publicKey,
      displayName: `Public ${suffix}`,
      acpCommand: 'my-agent',
      visibility: 'PUBLIC',
    });
    await createWorkload({
      name: `hidden-agent-wl-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: hiddenKey,
      displayName: `Hidden ${suffix}`,
      acpCommand: 'hidden-agent',
      visibility: 'HIDDEN',
      visibleTenantIds: [],
    });

    const { token } = await createFrontUser();
    const caps = await gql(CAPABILITIES, undefined, token);
    expect(caps.errors).toBeUndefined();
    const capabilities = caps.data.cloudHostCapabilities;
    expect(capabilities.enabled).toBe(true);
    const keys = capabilities.harnessOptions.map((item: { harnessKey: string }) => item.harnessKey);
    expect(keys).toContain(publicKey);
    expect(keys).not.toContain(hiddenKey);
    expect(keys).toContain('opencode');
    expect(capabilities.supportedHarnesses).toEqual(keys);
  }, 30_000);

  it('AGENT-WL3: 创建页标准目录隐藏 hidden 负载', async () => {
    const hiddenName = `hidden-std-${suffix}`;
    await createWorkload({
      name: hiddenName,
      initScript: 'echo ok',
      workloadKind: 'STANDARD',
      visibility: 'HIDDEN',
      visibleTenantIds: [],
    });

    const { token } = await createFrontUser();
    const catalog = await gql(CATALOG, undefined, token);
    expect(catalog.errors).toBeUndefined();
    expect(catalog.data.cloudHostWorkloadCatalog.some((item: { name: string }) => item.name === hiddenName)).toBe(false);
  }, 30_000);

  it('AGENT-CREATE3: 不可见 Harness 创建被拒且零新增', async () => {
    const hiddenKey = `hidden_create_${suffix}`;
    await createWorkload({
      name: `hidden-create-wl-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: hiddenKey,
      acpCommand: 'hidden-agent',
      visibility: 'HIDDEN',
      visibleTenantIds: [],
    });

    const db = (await mongoDb())!;
    const before = await db.collection('cloudhosts').countDocuments();
    const { token } = await createFrontUser();
    const res = await gql(
      CREATE_HOST,
      {
        input: {
          name: `hidden-host-${suffix}`,
          harnessKeys: [hiddenKey],
          specId: new mongoose.Types.ObjectId().toString(),
        },
      },
      token,
    );
    expect(res.errors?.[0]?.message).toBe(`harness is not available: ${hiddenKey}`);
    expect(await db.collection('cloudhosts').countDocuments()).toBe(before);
  }, 30_000);

  it('AGENT-CREATE4/5: 格式非法与新旧字段互斥文案', async () => {
    const { token } = await createFrontUser();
    const bad = await gql(
      CREATE_HOST,
      {
        input: {
          name: `bad-host-${suffix}`,
          harnessKeys: ['Bad_Key'],
          specId: new mongoose.Types.ObjectId().toString(),
        },
      },
      token,
    );
    expect(bad.errors?.[0]?.message).toBe('invalid harness key: Bad_Key');

    const exclusive = await gql(
      CREATE_HOST,
      {
        input: {
          name: `exclusive-host-${suffix}`,
          harnessKeys: ['opencode'],
          harnessTypes: ['OPENCODE'],
          specId: new mongoose.Types.ObjectId().toString(),
        },
      },
      token,
    );
    expect(exclusive.errors?.[0]?.message).toBe('harnessTypes and harnessKeys are mutually exclusive');
  }, 30_000);

  it('AGENT-SESSION2: 会话 acpServerType 格式非法逐字拒绝', async () => {
    const { token } = await createFrontUser();
    const res = await gql(
      CREATE_SESSION,
      {
        input: {
          controllerId: new mongoose.Types.ObjectId().toString(),
          workspaceId: new mongoose.Types.ObjectId().toString(),
          acpServerType: 'My_Agent',
        },
      },
      token,
    );
    expect(res.errors?.[0]?.message).toBe('invalid harness key: My_Agent');
  }, 30_000);
});

async function mongoDb(): Promise<mongoose.mongo.Db> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI missing');
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db!;
}
