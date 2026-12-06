/**
 * API-SXPF / API-SXPT / API-SXPS：会话分叉、标题双向同步与 systemPrompt。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  MONGODB_URI,
  createFreshController,
  createFrontUser,
  createStartedSession,
  getSession,
  gql,
  sessionStreamUrl,
  waitFor,
  waitForEvent,
  type FakeController,
} from './session-experience-support.js';
import mongoose from 'mongoose';

let token = '';
let controller: FakeController;

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  controller = await createFreshController(token);
});

afterAll(() => {
  (controller?.client as ClientSocket | undefined)?.disconnect();
});

const FORK = `
  mutation Fork($input: ForkSessionInput!) {
    forkSession(input: $input) {
      session { id status title forkedFromSessionId cwd }
    }
  }
`;

const UPDATE_TITLE = `
  mutation UpdateTitle($input: UpdateSessionTitleInput!) {
    updateSessionTitle(input: $input) {
      session { id title }
      syncedToAgent
    }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) {
      session { id title systemPrompt }
    }
  }
`;

describe('API-SXPF 会话分叉', () => {
  it('API-SXPF1: fork 黄金路径（建档 + acp:fork 载荷 + 继承字段）', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);

    const forkEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:fork', 15000);
    const result = await gql<{ forkSession: { session: Record<string, any> } }>(
      FORK,
      { input: { sessionId: sourceId } },
      token,
    );
    const forked = result.forkSession.session;
    expect(forked.forkedFromSessionId).toBe(sourceId);
    expect(forked.title).toMatch(/^分叉自 /);

    const forkPayload = await forkEvent;
    expect(forkPayload).toMatchObject({
      sessionId: forked.id,
      sourceSessionId: sourceId,
      forkFromExternalSessionId: `ext-${sourceId}`,
    });
    // 继承源会话 MCP 装配：为新会话重新签发 endpoint（非空 serverNames）
    expect(forkPayload.mcpEndpoint).toBeDefined();
    expect((forkPayload.mcpEndpoint as { serverNames: string[] }).serverNames.length).toBeGreaterThan(0);
    expect(forkPayload).not.toHaveProperty('systemPrompt');

    controller.client.emit('acp:fork:result', {
      requestId: forkPayload.requestId,
      sessionId: forked.id,
      success: true,
      externalSessionId: `ext-fork-${forked.id}`,
      modes: [],
      configOptions: [],
    });

    const converged = await waitFor(async () => {
      const current = await getSession(token, forked.id);
      return current?.status === 'idling' ? current : null;
    });
    expect(converged!.forkedFromSessionId).toBe(sourceId);
    // 源会话只读引用不受影响
    expect((await getSession(token, sourceId))!.status).toBe('idling');
  });

  it('API-SXPF2: fork 失败零残留（红线）', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);
    const forkEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:fork', 15000);
    const result = await gql<{ forkSession: { session: { id: string } } }>(
      FORK,
      { input: { sessionId: sourceId } },
      token,
    );
    const forkedId = result.forkSession.session.id;
    const forkPayload = await forkEvent;
    controller.client.emit('acp:fork:result', {
      requestId: forkPayload.requestId,
      sessionId: forkedId,
      success: false,
      error: 'session/fork rejected',
    });

    const removed = await waitFor(async () => {
      const current = await getSession(token, forkedId);
      return current === null ? true : null;
    });
    expect(removed).toBe(true);
    if (MONGODB_URI) {
      if (mongoose.connection.readyState === 0) {
        await mongoose.connect(MONGODB_URI, { tlsAllowInvalidCertificates: true } as never);
      }
      const db = mongoose.connection.db!;
      const oid = new mongoose.Types.ObjectId(forkedId);
      expect(await db.collection('sessionplans').countDocuments({ sessionId: oid })).toBe(0);
      expect(await db.collection('acpmessages').countDocuments({ sessionId: oid })).toBe(0);
    }
  });

  it('API-SXPF3: 能力不支持 FORK_UNSUPPORTED（不建档）', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.fork'],
    });
    await expect(
      gql(FORK, { input: { sessionId: sourceId } }, token),
    ).rejects.toMatchObject({ message: 'FORK_UNSUPPORTED' });
  });

  it('API-SXPF3b: 源会话 externalSessionId 不可用 FORK_SOURCE_UNAVAILABLE', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);
    if (!MONGODB_URI) return;
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(MONGODB_URI, { tlsAllowInvalidCertificates: true } as never);
    }
    await mongoose.connection.db!
      .collection('sessions')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(sourceId) },
        { $unset: { externalSessionId: '' } },
      );
    await expect(
      gql(FORK, { input: { sessionId: sourceId } }, token),
    ).rejects.toMatchObject({ message: 'FORK_SOURCE_UNAVAILABLE' });
  });
});

describe('API-SXPT 标题双向同步', () => {
  it('API-SXPT1: 平台改名即时生效 + 下发 acp:set-title + syncedToAgent=true', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const titleEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:set-title', 15000);

    const result = await gql<{
      updateSessionTitle: { session: { title: string }; syncedToAgent: boolean };
    }>(UPDATE_TITLE, { input: { sessionId, title: '新标题' } }, token);

    expect(result.updateSessionTitle.syncedToAgent).toBe(true);
    expect(result.updateSessionTitle.session.title).toBe('新标题');
    expect((await getSession(token, sessionId))!.title).toBe('新标题');

    const payload = await titleEvent;
    expect(payload).toMatchObject({ sessionId, title: '新标题' });

    // 同值回执：无二次变更
    controller.client.emit('acp:set-title:result', {
      sessionId,
      success: true,
      title: '新标题',
    });
    await new Promise((r) => setTimeout(r, 300));
    expect((await getSession(token, sessionId))!.title).toBe('新标题');
  });

  it('API-SXPT2: Agent 归一化值收敛展示', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const titleEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:set-title', 15000);
    await gql(UPDATE_TITLE, { input: { sessionId, title: '请求标题' } }, token);
    await titleEvent;

    controller.client.emit('acp:set-title:result', {
      sessionId,
      success: true,
      title: '  Agent 归一标题  ',
    });
    const converged = await waitFor(async () => {
      const current = await getSession(token, sessionId);
      return current?.title === 'Agent 归一标题' ? current : null;
    });
    expect(converged!.title).toBe('Agent 归一标题');
  });

  it('API-SXPT3: 校验文案逐字 + 能力不支持短路（syncedToAgent=false）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    await expect(
      gql(UPDATE_TITLE, { input: { sessionId, title: '   ' } }, token),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });
    await expect(
      gql(UPDATE_TITLE, { input: { sessionId, title: 'x'.repeat(201) } }, token),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });

    const { sessionId: unsupportedId } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.setTitle'],
    });
    const sentBefore = controller.received.filter((item) => item.event === 'acp:set-title').length;
    const result = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId: unsupportedId, title: '平台标题' } },
      token,
    );
    expect(result.updateSessionTitle.syncedToAgent).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(controller.received.filter((item) => item.event === 'acp:set-title').length).toBe(sentBefore);
  });

  it('API-SXPT3b: Agent 失败回执不阻断平台改名', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const titleEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:set-title', 15000);
    const result = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId, title: '保持生效' } },
      token,
    );
    expect(result.updateSessionTitle.syncedToAgent).toBe(true);
    const payload = await titleEvent;
    controller.client.emit('acp:set-title:result', {
      sessionId,
      success: false,
      error: 'rejected',
    });
    await new Promise((r) => setTimeout(r, 300));
    expect((await getSession(token, sessionId))!.title).toBe('保持生效');
    expect(payload.title).toBe('保持生效');
  });
});

describe('API-SXPS systemPrompt', () => {
  it('API-SXPS1: 透传 canonical append 纯文本单块 + 快照落库', async () => {
    const { sessionId, startPayload } = await createStartedSession(token, controller, {
      systemPrompt: '角色设定',
    });
    expect(startPayload.systemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: '角色设定' }],
    });
    expect((await getSession(token, sessionId))!.systemPrompt).toBe('角色设定');
  });

  it('API-SXPS1b: 空串视为未填（载荷无 systemPrompt、快照 null）', async () => {
    const { sessionId, startPayload } = await createStartedSession(token, controller, {
      systemPrompt: '   ',
    });
    expect(startPayload.systemPrompt).toBeUndefined();
    expect((await getSession(token, sessionId))!.systemPrompt).toBeNull();
  });

  it('API-SXPS2: 超长 32,001 字符 → GraphQL 校验错误（不建档）', async () => {
    // 门控层级：systemPrompt 是否随 session/new 下发的门控在 agent-controller bridge；
    // 本层只断言 agent-api 入参校验与 controller-api 透传（bridge 门控见 T-SXPADP7b）。
    const workspaceRes = await gql<{ createWorkspace: { id: string } }>(
      `mutation CreateWorkspace($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }`,
      { input: { controllerId: controller.controllerId, path: `/tmp/sxp-long-${Date.now()}` } },
      token,
    );
    await expect(
      gql(CREATE_SESSION, {
        input: {
          controllerId: controller.controllerId,
          acpServerType: 'opencode',
          workspaceId: workspaceRes.createWorkspace.id,
          systemPrompt: 'x'.repeat(32001),
        },
      }, token),
    ).rejects.toMatchObject({ message: expect.stringContaining('32000') });
  });
});
