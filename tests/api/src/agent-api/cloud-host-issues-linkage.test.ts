import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

/**
 * 云电脑 GitHub Issues 联动配置 —— 黑盒用例 T-GHIL1 ~ T-GHIL6。
 *
 * 前置：`aspire start` + 一个 RUNNING 云电脑控制器（`CLOUD_HOST_CONTROLLER_ID`）
 * 与已绑定 Github 账号（标签同步走真实 GitHub API）。缺失时相关用例跳过。
 */
const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_ID = process.env.CLOUD_HOST_CONTROLLER_ID ?? '';

async function gql<T = Record<string, any>>(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
): Promise<T> {
  const res = await fetch(AGENT_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data as T;
}

/** 同 `gql`，但保留 GraphQL errors（错误文案逐字断言用）。 */
function gqlRequest(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
): Promise<Response> {
  return fetch(AGENT_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
}

const LIST_LINKAGES = `
  query ListLinkages($controllerId: ID!) {
    cloudHostIssuesLinkages(controllerId: $controllerId) {
      id controllerId configuredWorkflowId configuredWorkflowName labelName repoFullNames
    }
  }
`;

const CREATE_LINKAGE = `
  mutation CreateLinkage($input: CloudHostIssuesLinkageInput!) {
    createCloudHostIssuesLinkage(input: $input) {
      id configuredWorkflowName labelName repoFullNames
    }
  }
`;

const UPDATE_LINKAGE = `
  mutation UpdateLinkage($id: ID!, $input: CloudHostIssuesLinkageInput!) {
    updateCloudHostIssuesLinkage(id: $id, input: $input) { id labelName }
  }
`;

const DELETE_LINKAGE = `
  mutation DeleteLinkage($id: ID!) { deleteCloudHostIssuesLinkage(id: $id) }
`;

const CLEANUP_LABELS = `
  mutation Cleanup($controllerId: ID!) {
    cleanupCloudHostIssuesLabels(controllerId: $controllerId) { deleted failed }
  }
`;

let token = '';

const WORKFLOW_ID = process.env.CLOUD_HOST_WORKFLOW_ID ?? '';
const TEST_REPO = process.env.GITHUB_TEST_REPO ?? '';
const hasConfigEnv = Boolean(CONTROLLER_ID && WORKFLOW_ID);

beforeAll(async () => {
  token = (await createFrontUser(undefined, 'Passw0rd!')).token;
});

describe('T-GHIL 云电脑 Issues 联动配置', () => {
  it('T-GHIL0 未认证拒绝', async () => {
    const res = await fetch(AGENT_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: LIST_LINKAGES, variables: { controllerId: CONTROLLER_ID || 'x' } }),
    });
    const body = await res.json();
    expect(JSON.stringify(body)).toContain('Not authenticated');
  });

  it('T-GHIL2a 非云电脑控制器 → cloud host not found', async () => {
    await expect(
      gql(LIST_LINKAGES, { controllerId: '507f1f77bcf86cd799439011' }, token),
    ).rejects.toThrow('cloud host not found');
  });

  it('T-GHIL2b 非法标签 → invalid label name', async () => {
    if (!CONTROLLER_ID) return;
    await expect(
      gql(
        CREATE_LINKAGE,
        {
          input: {
            controllerId: CONTROLLER_ID,
            configuredWorkflowId: '507f1f77bcf86cd799439012',
            labelName: 'a,b',
            repoFullNames: ['a/b'],
          },
        },
        token,
      ),
    ).rejects.toThrow('invalid label name');
  });

  it('T-GHIL2c 空仓库 → at least one repo is required', async () => {
    if (!CONTROLLER_ID) return;
    await expect(
      gql(
        CREATE_LINKAGE,
        {
          input: {
            controllerId: CONTROLLER_ID,
            configuredWorkflowId: '507f1f77bcf86cd799439012',
            labelName: 'start-dev',
            repoFullNames: [],
          },
        },
        token,
      ),
    ).rejects.toThrow('at least one repo is required');
  });

  it.skipIf(!hasConfigEnv || !TEST_REPO)('T-GHIL1 创建与列表（标签同步到仓库）', async () => {
    const label = `start-api-${Date.now()}`;
    const created = await gql<{ createCloudHostIssuesLinkage: any }>(
      CREATE_LINKAGE,
      {
        input: {
          controllerId: CONTROLLER_ID,
          configuredWorkflowId: WORKFLOW_ID,
          labelName: label,
          repoFullNames: [TEST_REPO],
        },
      },
      token,
    );
    expect(created.createCloudHostIssuesLinkage.labelName).toBe(label);

    const listed = await gql<{ cloudHostIssuesLinkages: any[] }>(LIST_LINKAGES, {
      controllerId: CONTROLLER_ID,
    }, token);
    expect(listed.cloudHostIssuesLinkages.some((row) => row.labelName === label)).toBe(true);
  });

  it.skipIf(!hasConfigEnv)('T-GHIL2d 未授权仓库 → repo not authorized', async () => {
    await expect(
      gql(
        CREATE_LINKAGE,
        {
          input: {
            controllerId: CONTROLLER_ID,
            configuredWorkflowId: WORKFLOW_ID,
            labelName: `start-api-${Date.now()}`,
            repoFullNames: ['not-authorized/repo-xyz'],
          },
        },
        token,
      ),
    ).rejects.toThrow('repo not authorized: not-authorized/repo-xyz');
  });

  it.skipIf(!hasConfigEnv || !TEST_REPO)('T-GHIL4/5 改名不同步删旧标签；删除后清理', async () => {
    const label = `start-api-${Date.now()}`;
    const created = await gql<{ createCloudHostIssuesLinkage: any }>(
      CREATE_LINKAGE,
      {
        input: {
          controllerId: CONTROLLER_ID,
          configuredWorkflowId: WORKFLOW_ID,
          labelName: label,
          repoFullNames: [TEST_REPO],
        },
      },
      token,
    );
    const id = created.createCloudHostIssuesLinkage.id;

    const updated = await gql<{ updateCloudHostIssuesLinkage: any }>(
      UPDATE_LINKAGE,
      {
        id,
        input: {
          controllerId: CONTROLLER_ID,
          configuredWorkflowId: WORKFLOW_ID,
          labelName: `${label}-v2`,
          repoFullNames: [TEST_REPO],
        },
      },
      token,
    );
    expect(updated.updateCloudHostIssuesLinkage.labelName).toBe(`${label}-v2`);

    const removed = await gql<{ deleteCloudHostIssuesLinkage: boolean }>(
      DELETE_LINKAGE,
      { id },
      token,
    );
    expect(removed.deleteCloudHostIssuesLinkage).toBe(true);

    const cleanup = await gql<{ cleanupCloudHostIssuesLabels: any }>(
      CLEANUP_LABELS,
      { controllerId: CONTROLLER_ID },
      token,
    );
    expect(Array.isArray(cleanup.cleanupCloudHostIssuesLabels.deleted)).toBe(true);
  });
});

/**
 * 本地控制器 Issues 联动（API-LIL1/2，#613）：直连 Mongo 构造本地控制器 + 项目工作区。
 * 标签同步依赖真实 GitHub App 凭据，本期仅覆盖「落库前校验」与「唯一性维度」；同步链路沿用云电脑既有套件。
 */
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

async function localMongoDb(): Promise<mongoose.mongo.Db> {
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGODB_URI as string);
  return mongoose.connection.db as mongoose.mongo.Db;
}

describe.skipIf(!HAS_MONGO)('本地控制器 Issues 联动 API（API-LIL1/2）', () => {
  let user: Awaited<ReturnType<typeof createFrontUser>>;
  let controllerId = '';
  let workspaceId = '';
  let workspace2Id = '';
  let otherControllerId = '';
  let otherWorkspaceId = '';

  beforeAll(async () => {
    user = await createFrontUser(undefined, 'Passw0rd!');
    const db = await localMongoDb();
    const now = new Date();
    const globalWorkspace = await db
      .collection('workspaces')
      .findOne({ tenantId: new mongoose.Types.ObjectId(user.tenantId), type: 'global' });
    const globalWorkspaceId = globalWorkspace!._id as mongoose.Types.ObjectId;
    const makeController = async () => {
      const _id = new mongoose.Types.ObjectId();
      await db.collection('controllers').insertOne({
        _id,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        name: `local-${_id.toString().slice(-6)}`,
        hostname: `local-${_id.toString().slice(-6)}`,
        type: 'local',
        status: 'online',
        keyId: new mongoose.Types.ObjectId(),
        version: '2.19.0',
        workspaceId: globalWorkspaceId,
        createdAt: now,
        updatedAt: now,
      });
      return _id;
    };
    const makeWorkspace = async (cid: mongoose.Types.ObjectId, path: string) => {
      const _id = new mongoose.Types.ObjectId();
      await db.collection('controllerworkspaces').insertOne({
        _id,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        controllerId: cid,
        name: path.split('/').pop(),
        path,
        isEnabled: true,
        createdAt: now,
        updatedAt: now,
      });
      return _id;
    };

    const controller = await makeController();
    controllerId = controller.toString();
    workspaceId = (await makeWorkspace(controller, '/tmp/lil-ws-a')).toString();
    workspace2Id = (await makeWorkspace(controller, '/tmp/lil-ws-a2')).toString();
    const other = await makeController();
    otherControllerId = other.toString();
    otherWorkspaceId = (await makeWorkspace(other, '/tmp/lil-ws-b')).toString();
  }, 60_000);

  it('API-LIL1 本地校验：工作区必填 / 归属 / 仓库恰好 1 个', async () => {
    const noWorkspace = await gqlRequest(
      CREATE_LINKAGE,
      {
        input: {
          controllerId,
          configuredWorkflowId: '507f1f77bcf86cd799439012',
          labelName: 'start-local',
          repoFullNames: ['a/b'],
        },
      },
      user.token,
    );
    expect((await noWorkspace.json()).errors[0].message).toBe('Working directory not found');

    const wrongWorkspace = await gqlRequest(
      CREATE_LINKAGE,
      {
        input: {
          controllerId,
          controllerWorkspaceId: otherWorkspaceId,
          configuredWorkflowId: '507f1f77bcf86cd799439012',
          labelName: 'start-local',
          repoFullNames: ['a/b'],
        },
      },
      user.token,
    );
    expect((await wrongWorkspace.json()).errors[0].message).toBe('Working directory not found');

    const tooManyRepos = await gqlRequest(
      CREATE_LINKAGE,
      {
        input: {
          controllerId,
          controllerWorkspaceId: workspaceId,
          configuredWorkflowId: '507f1f77bcf86cd799439012',
          labelName: 'start-local',
          repoFullNames: ['a/b', 'c/d'],
        },
      },
      user.token,
    );
    expect((await tooManyRepos.json()).errors[0].message).toBe(
      'local linkage requires exactly 1 repo',
    );
  });

  it('API-LIL1b 非 cloud/local 控制器拒绝：文案逐字', async () => {
    const db = await localMongoDb();
    await db.collection('controllers').updateOne(
      { _id: new mongoose.Types.ObjectId(controllerId) },
      { $set: { type: 'github' } },
    );
    try {
      const res = await gqlRequest(LIST_LINKAGES, { controllerId }, user.token);
      expect((await res.json()).errors[0].message).toBe(
        'controller not supported: only cloud host or local controller',
      );
    } finally {
      await db.collection('controllers').updateOne(
        { _id: new mongoose.Types.ObjectId(controllerId) },
        { $set: { type: 'local' } },
      );
    }
  });

  it('API-LIL2 唯一性按控制器 + 工作区分维度：同控制器不同工作区可复用同标签', async () => {
    const db = await localMongoDb();
    const now = new Date();
    const base = {
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      controllerId: new mongoose.Types.ObjectId(controllerId),
      configuredWorkflowId: new mongoose.Types.ObjectId('507f1f77bcf86cd799439012'),
      configuredWorkflowName: '本地流程',
      labelName: 'start-dup',
      labelNameLower: 'start-dup',
      repoFullNames: ['a/b'],
      createdAt: now,
      updatedAt: now,
    };
    await db.collection('cloud_host_issues_linkages').insertOne({
      ...base,
      _id: new mongoose.Types.ObjectId(),
      controllerWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
    });

    // 同控制器第二个工作区：同标签名允许（唯一键含 controllerWorkspaceId）
    await expect(
      db.collection('cloud_host_issues_linkages').insertOne({
        ...base,
        _id: new mongoose.Types.ObjectId(),
        controllerWorkspaceId: new mongoose.Types.ObjectId(workspace2Id),
      }),
    ).resolves.toMatchObject({ acknowledged: true });

    // 同工作区重复标签：唯一索引拒绝
    await expect(
      db.collection('cloud_host_issues_linkages').insertOne({
        ...base,
        _id: new mongoose.Types.ObjectId(),
        controllerWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
