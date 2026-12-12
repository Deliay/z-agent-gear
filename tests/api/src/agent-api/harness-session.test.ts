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
 * 会话/历史 Harness key 放宽（AGENT-SESSION1/2/6 节选）。
 *
 * 契约：`contracts/agent-session.graphql`（String + 服务端格式校验）
 */
const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status acpServerType } }
  }
`;

const HISTORY = `
  query History($controllerId: ID!, $workspaceId: ID!, $acpServerType: String) {
    listHistorySessions(controllerId: $controllerId, workspaceId: $workspaceId, acpServerType: $acpServerType) {
      sessions { id }
      nextCursor
    }
  }
`;

const CLOSE = `mutation Close($id: ID!) { closeSession(id: $id) }`;

describe.skipIf(!HAS_MONGO)('Harness session key API (AGENT-SESSION)', () => {
  let user: FrontUser;
  let fake: FakeController;
  let workspaceId = '';

  beforeAll(async () => {
    user = await createFrontUser();
    workspaceId = await personalWorkspaceId(user.token);
    fake = await createFakeController(user.token, { autoAckStart: true });
  }, 60_000);

  afterAll(async () => {
    fake?.stop();
    await closeMongo();
  });

  it('AGENT-SESSION1: 自定义 key 创建会话并落库', async () => {
    const res = await gql<{ createSession: { session: { id: string; acpServerType: string } } }>(
      CREATE_SESSION,
      { input: { controllerId: fake.controllerId, workspaceId, acpServerType: 'my_agent' } },
      user.token,
    );
    expect(res.errors).toBeUndefined();
    const session = res.data!.createSession.session;
    expect(session.acpServerType).toBe('my_agent');

    const db = (await mongoDb())!;
    const doc = await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(session.id) });
    expect(doc?.acpServerType).toBe('my_agent');

    await gql(CLOSE, { id: session.id }, user.token);
  }, 30_000);

  it('AGENT-SESSION2: 格式非法逐字拒绝且零会话', async () => {
    const db = (await mongoDb())!;
    const before = await db.collection('sessions').countDocuments();
    const res = await gql(
      CREATE_SESSION,
      { input: { controllerId: fake.controllerId, workspaceId, acpServerType: 'My_Agent' } },
      user.token,
    );
    expect(res.errors?.[0]?.message).toBe('invalid harness key: My_Agent');
    expect(await db.collection('sessions').countDocuments()).toBe(before);
  }, 30_000);

  it('AGENT-SESSION6: 历史会话查询不再因枚举拒绝（自定义 key）', async () => {
    const res = await gql(
      HISTORY,
      { controllerId: fake.controllerId, workspaceId, acpServerType: 'my_agent' },
      user.token,
    );
    expect(res.errors).toBeUndefined();
    expect(res.data?.listHistorySessions).toBeTruthy();
  }, 30_000);
});
