import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  HAS_MONGO,
  gql,
  mongoDb,
  personalWorkspaceId,
  createFakeController,
  closeMongo,
  type FakeController,
} from '../support/control-plane.js';

/**
 * 会话/历史 Harness key 放宽（AGENT-SESSION1/2/3/4/5/6）。
 *
 * 契约：`contracts/agent-session.graphql`（String + 服务端格式/可用性校验）
 */
const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status acpServerType } }
  }
`;
const HANDOFF = `
  mutation Handoff($input: HandoffSessionInput!) {
    handoffSession(input: $input) { session { id acpServerType } }
  }
`;
const HISTORY = `
  query History($controllerId: ID!, $workspaceId: ID!, $acpServerType: String) {
    listHistorySessions(controllerId: $controllerId, workspaceId: $workspaceId, acpServerType: $acpServerType) {
      sessions { sessionId title cwd updatedAt }
      nextCursor
    }
  }
`;
const IMPORT = `
  mutation Import($controllerId: ID!, $workspaceId: ID!, $acpServerType: String, $sessionIds: [String!]!) {
    importHistorySessions(controllerId: $controllerId, workspaceId: $workspaceId, acpServerType: $acpServerType, sessionIds: $sessionIds) {
      sessionId
      success
      error
    }
  }
`;
const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;
const CLOSE = `mutation Close($id: ID!) { closeSession(id: $id) }`;

async function db() {
  return (await mongoDb())!;
}

describe.skipIf(!HAS_MONGO)('Harness session key API (AGENT-SESSION)', () => {
  let user: FrontUser;
  let fake: FakeController;
  let workspaceId = '';
  let controllerWorkspaceId = '';

  beforeAll(async () => {
    user = await createFrontUser();
    workspaceId = await personalWorkspaceId(user.token);
    fake = await createFakeController(user.token, { autoAckStart: true });
    // fake controller 完成注册后创建其名下的项目工作区，供 createSession/listHistorySessions 使用。
    const ws = await gql<{ createWorkspace: { id: string } }>(
      CREATE_WORKSPACE,
      { input: { controllerId: fake.controllerId, path: `/tmp/harness-session-${Date.now()}` } },
      user.token,
    );
    expect(ws.errors).toBeUndefined();
    controllerWorkspaceId = ws.data!.createWorkspace.id;
    // 历史列表命令：fake controller 立即回空页，避免 agent-api 轮询 Redis 等到超时。
    fake.client.on('acp:list-sessions', (payload: { requestId: string }) => {
      fake.client.emit('acp:list-sessions:result', {
        requestId: payload.requestId,
        success: true,
        sessions: [],
        nextCursor: null,
      });
    });
  }, 60_000);

  afterAll(async () => {
    fake?.stop();
    await closeMongo();
  });

  async function seedCloudHost(harnessKeys: string[]) {
    const database = await db();
    const controllerId = new mongoose.Types.ObjectId();
    const hostId = new mongoose.Types.ObjectId();
    const cwId = new mongoose.Types.ObjectId();
    const keyId = new mongoose.Types.ObjectId();
    const resourceWorkspaceId = new mongoose.Types.ObjectId(workspaceId);
    const now = new Date();
    await database.collection('controllers').insertOne({
      _id: controllerId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      workspaceId: resourceWorkspaceId,
      name: `cloud-${controllerId}`,
      hostname: `cloud-${controllerId}`,
      type: 'cloud',
      version: '2.30.0',
      keyId,
      createdAt: now,
      updatedAt: now,
    });
    await database.collection('controllerworkspaces').insertOne({
      _id: cwId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      controllerId,
      name: 'workspace',
      path: '/home/worker/workspace',
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    });
    await database.collection('cloudhosts').insertOne({
      _id: hostId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      name: `cloud-${hostId}`,
      harnessKeys,
      harnessTypes: [],
      status: 'RUNNING',
      controllerId,
      keyId,
      workspaceId: cwId,
      resourceWorkspaceId,
      readyAt: now,
      startedAt: now,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    await database.collection('cloudcontainers').insertOne({
      _id: new mongoose.Types.ObjectId(),
      name: `container-${hostId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: hostId.toString(),
      harnessTypes: harnessKeys,
      image: 'zero-tools/zag-worker:latest',
      createdAt: now,
      updatedAt: now,
    });
    return {
      controllerId: controllerId.toString(),
      workspaceId: cwId.toString(),
      hostId,
      cleanup: async () => {
        await database.collection('cloudcontainers').deleteMany({ hostId: hostId.toString() });
        await database.collection('cloudhosts').deleteOne({ _id: hostId });
        await database.collection('controllerworkspaces').deleteOne({ _id: cwId });
        await database.collection('controllers').deleteOne({ _id: controllerId });
      },
    };
  }

  it('AGENT-SESSION1: 云电脑已安装自定义 key 可创建会话并落库', async () => {
    const seeded = await seedCloudHost(['my_agent']);
    let sessionId = '';
    try {
      const res = await gql<{ createSession: { session: { id: string; acpServerType: string } } }>(
        CREATE_SESSION,
        {
          input: {
            controllerId: seeded.controllerId,
            workspaceId: seeded.workspaceId,
            acpServerType: 'my_agent',
          },
        },
        user.token,
      );
      expect(res.errors).toBeUndefined();
      sessionId = res.data!.createSession.session.id;
      expect(res.data!.createSession.session.acpServerType).toBe('my_agent');
      const doc = await (await db()).collection('sessions').findOne({
        _id: new mongoose.Types.ObjectId(sessionId),
      });
      expect(doc?.acpServerType).toBe('my_agent');
    } finally {
      if (sessionId) await gql(CLOSE, { id: sessionId }, user.token);
      await seeded.cleanup();
    }
  }, 30_000);

  it('AGENT-SESSION2: 格式非法逐字拒绝且零会话', async () => {
    const database = await db();
    const before = await database.collection('sessions').countDocuments();
    const res = await gql(
      CREATE_SESSION,
      { input: { controllerId: fake.controllerId, workspaceId: controllerWorkspaceId, acpServerType: 'My_Agent' } },
      user.token,
    );
    expect(res.errors?.[0]?.message).toBe('invalid harness key: My_Agent');
    expect(await database.collection('sessions').countDocuments()).toBe(before);
  }, 30_000);

  it('AGENT-SESSION3: 未安装 key → unsupported harness type', async () => {
    const seeded = await seedCloudHost(['opencode']);
    try {
      const res = await gql(
        CREATE_SESSION,
        {
          input: {
            controllerId: seeded.controllerId,
            workspaceId: seeded.workspaceId,
            acpServerType: 'not_installed',
          },
        },
        user.token,
      );
      expect(res.errors?.[0]?.message).toBe('unsupported harness type: not_installed');
    } finally {
      await seeded.cleanup();
    }
  }, 30_000);

  it('AGENT-SESSION4: 隐藏但已安装的 key 仍可创建会话（会话层不叠加可见性）', async () => {
    const seeded = await seedCloudHost(['hidden_agent']);
    let sessionId = '';
    try {
      const res = await gql<{ createSession: { session: { id: string } } }>(
        CREATE_SESSION,
        {
          input: {
            controllerId: seeded.controllerId,
            workspaceId: seeded.workspaceId,
            acpServerType: 'hidden_agent',
          },
        },
        user.token,
      );
      expect(res.errors).toBeUndefined();
      sessionId = res.data!.createSession.session.id;
    } finally {
      if (sessionId) await gql(CLOSE, { id: sessionId }, user.token);
      await seeded.cleanup();
    }
  }, 30_000);

  it('AGENT-SESSION5: 接力目标格式非法/不可用文案', async () => {
    const seeded = await seedCloudHost(['opencode']);
    let sourceId = '';
    try {
      const source = await gql<{ createSession: { session: { id: string } } }>(
        CREATE_SESSION,
        {
          input: {
            controllerId: seeded.controllerId,
            workspaceId: seeded.workspaceId,
            acpServerType: 'opencode',
          },
        },
        user.token,
      );
      expect(source.errors).toBeUndefined();
      sourceId = source.data!.createSession.session.id;
      // 源会话上下文就绪（G3）：离线 seeded controller 不会推进 ACP，显式归一为 idling + cwd。
      await (await db()).collection('sessions').updateOne(
        { _id: new mongoose.Types.ObjectId(sourceId) },
        { $set: { status: 'idling', cwd: '/home/worker/workspace' } },
      );

      const badFormat = await gql(
        HANDOFF,
        { input: { sourceSessionId: sourceId, targetAcpServerType: 'Bad_Key' } },
        user.token,
      );
      expect(badFormat.errors?.[0]?.message).toBe('invalid harness key: Bad_Key');

      const unavailable = await gql(
        HANDOFF,
        { input: { sourceSessionId: sourceId, targetAcpServerType: 'not_installed' } },
        user.token,
      );
      expect(unavailable.errors?.[0]?.message).toBe('HANDOFF_TARGET_UNAVAILABLE');
    } finally {
      if (sourceId) await gql(CLOSE, { id: sourceId }, user.token);
      await seeded.cleanup();
    }
  }, 30_000);

  it('AGENT-SESSION6: list/import history 传自定义 key 不再因枚举拒绝', async () => {
    const history = await gql<{
      listHistorySessions: { sessions: Array<{ sessionId: string }>; nextCursor: string | null };
    }>(
      HISTORY,
      { controllerId: fake.controllerId, workspaceId: controllerWorkspaceId, acpServerType: 'my_agent' },
      user.token,
    );
    expect(history.errors).toBeUndefined();
    expect(history.data?.listHistorySessions.sessions).toEqual([]);
    expect(history.data?.listHistorySessions.nextCursor).toBeNull();

    const imported = await gql(
      IMPORT,
      {
        controllerId: fake.controllerId,
        workspaceId: controllerWorkspaceId,
        acpServerType: 'my_agent',
        sessionIds: [],
      },
      user.token,
    );
    expect(imported.errors).toBeUndefined();
    expect(imported.data?.importHistorySessions).toEqual([]);
  }, 30_000);
});
