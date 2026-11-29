import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  createFrontUser,
  loginFrontUser,
  DEFAULT_FRONT_USER_PASSWORD,
  uniqueFrontUsername,
  type FrontUser,
} from '../support/front-users.js';

/**
 * Workgroup API 集成测试（需求 #608 / 计划 Phase 4 API-WG1~5）。
 *
 * 前置：`aspire start && aspire wait agent-api`，并注入 `MONGODB_URI`（直写四集合种子；
 * Aspire 默认 TLS 自签证书需追加 `tlsAllowInvalidCertificates=true`）与 `INTERNAL_API_TOKEN`（开户）。
 * 缺 `MONGODB_URI` 时整组跳过（与其他 DB 断言套件同口径）。
 *
 * 矩阵：
 * - API-WG1 workgroups/workgroup 查询：归属、跨租户不可见、messages 元数据不含 body；
 * - API-WG2 workgroupMessageBody 正文分离；
 * - API-WG3 archiveWorkgroup：成员 DESTROYED + ARCHIVED + 幂等；
 * - API-WG4 deleteWorkgroup：软删、列表过滤、幂等；
 * - API-WG5 workgroup 会话不出现在 sessions、archiveSession 拒绝。
 */

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const MONGODB_URI = process.env.MONGODB_URI;

type GqlResult<T = any> = { data?: T; errors?: Array<{ message: string }> };

async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<GqlResult<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const res = await fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  return (await res.json()) as GqlResult<T>;
}

function expectNoErrors<T>(result: GqlResult<T>): T {
  expect(result.errors, JSON.stringify(result.errors)).toBeUndefined();
  return result.data as T;
}

const MY_WORKSPACES = `
  query { myWorkspaces { id name type tenant { id name type } } }
`;

const WORKGROUP_FIELDS = `
  id name status controllerId workspaceId createdAt
  members { id slug kind subject statusSubject statusDescription state sessionId createdAt destroyedAt }
  messages { id slug subject description sender receivers createdAt }
`;

const WORKGROUPS = `query { workgroups { ${WORKGROUP_FIELDS} } }`;
const WORKGROUP = `query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_FIELDS} } }`;
const MESSAGE_BODY = `query Body($id: ID!) { workgroupMessageBody(id: $id) { id body } }`;
const ARCHIVE = `mutation Archive($id: ID!) { archiveWorkgroup(id: $id) { id status members { slug state } } }`;
const DELETE = `mutation Delete($id: ID!) { deleteWorkgroup(id: $id) }`;
const SESSIONS = `query { sessions { id workflowInstanceId workgroupInstanceId } }`;
const ARCHIVE_SESSION = `mutation ArchiveSession($id: ID!) { archiveSession(id: $id, archived: true) }`;

interface SeededWorkgroup {
  groupId: string;
  orchestratorId: string;
  devId: string;
  broadcastId: string;
  directedId: string;
  sessionId: string;
}

const describeIfDb = MONGODB_URI ? describe : describe.skip;

describeIfDb('agent-api Workgroup API（API-WG1~5）', () => {
  let user: FrontUser;
  let otherUser: FrontUser;
  let globalWorkspaceId: string;
  let seeded: SeededWorkgroup;
  let otherGroupId: string;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await mongoose.connect(MONGODB_URI!, { serverSelectionTimeoutMS: 10_000 });
    const db = mongoose.connection.db!;

    const created = await createFrontUser(uniqueFrontUsername('wg'));
    createdUserIds.push(created.userId);
    const login = await loginFrontUser(created.username, DEFAULT_FRONT_USER_PASSWORD);
    user = { ...created, token: login.token };

    const otherCreated = await createFrontUser(uniqueFrontUsername('wgo'));
    createdUserIds.push(otherCreated.userId);
    const otherLogin = await loginFrontUser(
      otherCreated.username,
      DEFAULT_FRONT_USER_PASSWORD,
    );
    otherUser = { ...otherCreated, token: otherLogin.token };

    const ws = expectNoErrors<{
      myWorkspaces: Array<{ id: string; type: string; tenant: { id: string } }>;
    }>(await gql(MY_WORKSPACES, undefined, user.token));
    globalWorkspaceId = ws.myWorkspaces.find((entry) => entry.type === 'global')!.id;

    const otherWs = expectNoErrors<{
      myWorkspaces: Array<{ id: string; type: string; tenant: { id: string } }>;
    }>(await gql(MY_WORKSPACES, undefined, otherUser.token));
    const otherGlobalWorkspaceId = otherWs.myWorkspaces.find(
      (entry) => entry.type === 'global',
    )!.id;

    const now = new Date();
    const groupId = new mongoose.Types.ObjectId();
    const orchestratorId = new mongoose.Types.ObjectId();
    const devId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    const broadcastId = new mongoose.Types.ObjectId();
    const directedId = new mongoose.Types.ObjectId();
    const controllerId = new mongoose.Types.ObjectId();
    const controllerWorkspaceId = new mongoose.Types.ObjectId();

    await db.collection('workgroups').insertOne({
      _id: groupId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      workspaceId: new mongoose.Types.ObjectId(globalWorkspaceId),
      controllerWorkspaceId,
      name: 'API 工作组',
      goal: '验收 API',
      controllerId,
      agentConfig: {
        acpServerType: 'opencode',
        initNewWorktree: true,
      },
      status: 'ACTIVE',
      orchestratorMemberId: orchestratorId,
      archivedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    await db.collection('workgroupmembers').insertMany([
      {
        _id: orchestratorId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workgroupId: groupId,
        slug: 'orchestrator',
        kind: 'ORCHESTRATOR',
        subject: '@orchestrator',
        initialPrompt: '验收 API',
        state: 'ACTIVE',
        sessionId,
        statusSubject: '统筹中',
        statusDescription: '编排验收',
        statusUpdatedAt: now,
        destroyedAt: null,
        failReason: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: devId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workgroupId: groupId,
        slug: 'dev',
        kind: 'MEMBER',
        subject: '开发',
        initialPrompt: '实现',
        state: 'ACTIVE',
        sessionId: null,
        statusSubject: null,
        statusDescription: null,
        statusUpdatedAt: null,
        destroyedAt: null,
        failReason: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await db.collection('workgroupmessages').insertMany([
      {
        _id: broadcastId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workgroupId: groupId,
        slug: 'broadcast-1',
        subject: '全员同步',
        description: '广播描述',
        body: '广播正文',
        senderSlug: 'orchestrator',
        receiverSlugs: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: directedId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workgroupId: groupId,
        slug: 'direct-1',
        subject: '定向同步',
        description: '定向描述',
        body: '定向正文',
        senderSlug: 'orchestrator',
        receiverSlugs: ['dev'],
        createdAt: new Date(now.getTime() + 1),
        updatedAt: now,
      },
    ]);

    // 工作组会话：不应出现在 sessions 列表，也不允许 archiveSession
    await db.collection('sessions').insertOne({
      _id: sessionId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      workspaceId: new mongoose.Types.ObjectId(globalWorkspaceId),
      controllerId,
      controllerName: '种子控制器',
      acpServerType: 'opencode',
      status: 'idling',
      title: 'orchestrator 会话',
      workgroupInstanceId: groupId,
      workgroupMemberId: orchestratorId,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    // 另一租户的工作组：当前用户不可见
    otherGroupId = new mongoose.Types.ObjectId().toString();
    await db.collection('workgroups').insertOne({
      _id: new mongoose.Types.ObjectId(otherGroupId),
      userId: new mongoose.Types.ObjectId(otherUser.userId),
      tenantId: new mongoose.Types.ObjectId(otherUser.tenantId),
      workspaceId: new mongoose.Types.ObjectId(otherGlobalWorkspaceId),
      controllerWorkspaceId: new mongoose.Types.ObjectId(),
      name: '他人工作组',
      goal: '不可见',
      controllerId: new mongoose.Types.ObjectId(),
      agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      status: 'ACTIVE',
      orchestratorMemberId: null,
      archivedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    seeded = {
      groupId: groupId.toString(),
      orchestratorId: orchestratorId.toString(),
      devId: devId.toString(),
      broadcastId: broadcastId.toString(),
      directedId: directedId.toString(),
      sessionId: sessionId.toString(),
    };
  }, 60_000);

  afterAll(async () => {
    if (MONGODB_URI && mongoose.connection.db) {
      const db = mongoose.connection.db;
      const userIds = createdUserIds.map((id) => new mongoose.Types.ObjectId(id));
      await Promise.all([
        db.collection('workgroups').deleteMany({ userId: { $in: userIds } }),
        db.collection('workgroupmembers').deleteMany({ userId: { $in: userIds } }),
        db.collection('workgroupmessages').deleteMany({ userId: { $in: userIds } }),
        db.collection('workgroupmessagereads').deleteMany({ userId: { $in: userIds } }),
        db.collection('sessions').deleteMany({ userId: { $in: userIds } }),
      ]);
    }
    await mongoose.disconnect();
  });

  it('API-WG1: 未认证拒绝；归属与跨租户隔离；messages 元数据不含 body', async () => {
    const anonymous = await gql(WORKGROUPS);
    expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');

    const list = expectNoErrors<{
      workgroups: Array<{
        id: string;
        name: string;
        status: string;
        members: Array<{ slug: string; kind: string; state: string; sessionId: string | null }>;
        messages: Array<{ id: string; slug: string; sender: string; receivers: string[] }>;
      }>;
    }>(await gql(WORKGROUPS, undefined, user.token));

    const ids = list.workgroups.map((group) => group.id);
    expect(ids).toContain(seeded.groupId);
    expect(ids).not.toContain(otherGroupId);

    const group = list.workgroups.find((entry) => entry.id === seeded.groupId)!;
    expect(group).toMatchObject({ name: 'API 工作组', status: 'ACTIVE' });
    expect(group.members.map((member) => member.slug)).toEqual(['orchestrator', 'dev']);
    expect(group.members.find((member) => member.slug === 'orchestrator')).toMatchObject({
      kind: 'ORCHESTRATOR',
      state: 'ACTIVE',
      sessionId: seeded.sessionId,
    });
    expect(group.messages.map((message) => message.slug)).toEqual([
      'broadcast-1',
      'direct-1',
    ]);
    expect(group.messages[0]).toMatchObject({ sender: 'orchestrator', receivers: [] });
    expect(group.messages[1]).toMatchObject({ receivers: ['dev'] });
    // 契约不含正文
    expect(group.messages[0]).not.toHaveProperty('body');

    const single = expectNoErrors<{ workgroup: { id: string } | null }>(
      await gql(WORKGROUP, { id: seeded.groupId }, user.token),
    );
    expect(single.workgroup?.id).toBe(seeded.groupId);

    const foreign = expectNoErrors<{ workgroup: { id: string } | null }>(
      await gql(WORKGROUP, { id: otherGroupId }, user.token),
    );
    expect(foreign.workgroup).toBeNull();
  });

  it('API-WG2: workgroupMessageBody 正文分离 + 越权不可见', async () => {
    const body = expectNoErrors<{ workgroupMessageBody: { id: string; body: string } }>(
      await gql(MESSAGE_BODY, { id: seeded.broadcastId }, user.token),
    );
    expect(body.workgroupMessageBody).toEqual({
      id: seeded.broadcastId,
      body: '广播正文',
    });

    const foreign = await gql(
      MESSAGE_BODY,
      { id: seeded.broadcastId },
      otherUser.token,
    );
    expect(expectNoErrors(foreign).workgroupMessageBody).toBeNull();
  });

  it('API-WG3: archiveWorkgroup 成员 DESTROYED + ARCHIVED，幂等', async () => {
    const first = expectNoErrors<{
      archiveWorkgroup: { status: string; members: Array<{ state: string }> };
    }>(await gql(ARCHIVE, { id: seeded.groupId }, user.token));
    expect(first.archiveWorkgroup.status).toBe('ARCHIVED');
    expect(first.archiveWorkgroup.members.every((member) => member.state === 'DESTROYED')).toBe(
      true,
    );

    const second = expectNoErrors<{ archiveWorkgroup: { status: string } }>(
      await gql(ARCHIVE, { id: seeded.groupId }, user.token),
    );
    expect(second.archiveWorkgroup.status).toBe('ARCHIVED');

    expect(await gql(ARCHIVE, { id: seeded.groupId }, otherUser.token)).toMatchObject({
      errors: [expect.objectContaining({ message: '工作组不存在或无权限' })],
    });
  });

  it('API-WG4: deleteWorkgroup 先归档再软删、列表过滤、幂等', async () => {
    expect(expectNoErrors<{ deleteWorkgroup: boolean }>(
      await gql(DELETE, { id: seeded.groupId }, user.token),
    ).deleteWorkgroup).toBe(true);
    expect(expectNoErrors<{ deleteWorkgroup: boolean }>(
      await gql(DELETE, { id: seeded.groupId }, user.token),
    ).deleteWorkgroup).toBe(true);

    const list = expectNoErrors<{ workgroups: Array<{ id: string }> }>(
      await gql(WORKGROUPS, undefined, user.token),
    );
    expect(list.workgroups.map((group) => group.id)).not.toContain(seeded.groupId);

    const single = expectNoErrors<{ workgroup: { id: string } | null }>(
      await gql(WORKGROUP, { id: seeded.groupId }, user.token),
    );
    expect(single.workgroup).toBeNull();
  });

  it('API-WG5: 工作组会话不出现在 sessions 列表、archiveSession 拒绝', async () => {
    const sessions = expectNoErrors<{
      sessions: Array<{ id: string; workgroupInstanceId: string | null }>;
    }>(await gql(SESSIONS, undefined, user.token));
    expect(sessions.sessions.map((session) => session.id)).not.toContain(seeded.sessionId);

    const archived = await gql(ARCHIVE_SESSION, { id: seeded.sessionId }, user.token);
    expect(archived.errors?.[0]?.message).toBe('ARCHIVE_WORKGROUP_SESSION_UNSUPPORTED');
  });
});
