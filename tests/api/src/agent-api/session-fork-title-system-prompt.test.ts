/**
 * API-SXPF / API-SXPT / API-SXPS：会话分叉、标题双向同步与 systemPrompt。
 *
 * 覆盖黄金路径、失败零残留（含 30s 不应答超时）、能力门控、越权隔离、
 * Agent 归一化收敛、SSE title:changed 与 systemPrompt 明文泄露红线扫描。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  collectSseEventsUntil,
  connectDb,
  createFreshController,
  createFrontUser,
  createPendingSession,
  createStartedSession,
  findMessages,
  findPlans,
  findSessionDoc,
  getMessages,
  getSession,
  gql,
  listSessions,
  sendSessionMessage,
  sessionStreamUrl,
  waitUntil,
  watchRedis,
  type FakeController,
} from './session-experience-support.js';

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
      session { id title systemPrompt status }
    }
  }
`;

interface ForkedSession {
  id: string;
  status: string;
  title: string;
  forkedFromSessionId: string;
  cwd: string;
  externalSessionId?: string | null;
  currentModeId?: string | null;
  currentModelId?: string | null;
}

async function forkAndAck(
  sourceId: string,
  resultExtra: Record<string, unknown> = {},
): Promise<{ forked: ForkedSession; payload: Record<string, unknown> }> {
  const forkEvent = waitForControllerEventMatching(
    'acp:fork',
    (data) => data.sourceSessionId === sourceId,
    'acp:fork',
  );
  const result = await gql<{ forkSession: { session: ForkedSession } }>(
    FORK,
    { input: { sessionId: sourceId } },
    token,
  );
  const payload = await forkEvent;
  expect(payload).toMatchObject({ sessionId: result.forkSession.session.id, sourceSessionId: sourceId });
  controller.client.emit('acp:fork:result', {
    requestId: payload.requestId,
    sessionId: result.forkSession.session.id,
    success: true,
    externalSessionId: `ext-fork-${result.forkSession.session.id}`,
    modes: [],
    configOptions: [],
    ...resultExtra,
  });
  const forked = await waitUntil(async () => {
    const current = await getSession(token, result.forkSession.session.id);
    return current?.status === 'idling' ? (current as unknown as ForkedSession) : null;
  }, 'fork idling', 15000);
  return { forked, payload };
}

function waitForControllerEventMatching(
  event: string,
  predicate: (data: Record<string, any>) => boolean,
  label: string,
  timeoutMs = 15000,
): Promise<Record<string, any>> {
  return waitUntil(
    async () => controller.received.find((item) => item.event === event && predicate(item.data))?.data ?? null,
    label,
    timeoutMs,
    50,
  );
}

describe('API-SXPF 会话分叉', () => {
  it('API-SXPF1: fork 黄金路径（建档 + acp:fork 载荷 + 继承 + 独立可续聊）', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller, {
      startResult: {
        modes: [{ id: 'build', name: 'Build' }],
        currentModeId: 'build',
        currentModel: { id: 'm1', name: 'M1' },
        currentModelId: 'm1',
      },
    });
    const source = (await getSession(token, sourceId))!;

    const { forked, payload } = await forkAndAck(sourceId, {
      modes: [{ id: 'build', name: 'Build' }],
      currentModeId: 'build',
      currentModel: { id: 'm1', name: 'M1' },
      currentModelId: 'm1',
    });

    expect(forked.forkedFromSessionId).toBe(sourceId);
    expect(forked.title).toMatch(/^分叉自 /);
    expect(forked.cwd).toBe(source.cwd);
    // 继承模式/模型
    expect(forked.currentModeId).toBe('build');
    expect(forked.currentModelId).toBe('m1');
    // GraphQL 返回 ForkSessionPayload.session（payload.session 断言已在上方 fork 调用）

    // acp:fork 载荷 = acp:start 同构 + sourceSessionId + forkFromExternalSessionId
    expect(payload).toMatchObject({
      sourceSessionId: sourceId,
      forkFromExternalSessionId: `ext-${sourceId}`,
      modeId: 'build',
      modelId: 'm1',
    });
    expect(payload).not.toHaveProperty('systemPrompt');
    // MCP 装配继承：为新会话重新签发 endpoint
    expect(payload.mcpEndpoint).toBeDefined();
    expect((payload.mcpEndpoint as { serverNames: string[] }).serverNames.length).toBeGreaterThan(0);

    // 最终收敛：externalSessionId 为 fork 返回值
    expect(forked.externalSessionId).toBe(`ext-fork-${forked.id}`);

    // 工作区/控制器工作区在 DB 层继承
    const sourceDoc = (await findSessionDoc(sourceId))!;
    const forkDoc = (await findSessionDoc(forked.id))!;
    expect(String(forkDoc.workspaceId)).toBe(String(sourceDoc.workspaceId));
    expect(String(forkDoc.controllerWorkspaceId)).toBe(String(sourceDoc.controllerWorkspaceId));
    expect(String(forkDoc.forkedFromSessionId)).toBe(String(sourceDoc._id));

    // 新会话独立可续聊
    await sendSessionMessage(token, forked.id, 'fork-hello');
    await waitForControllerEventMatching(
      'acp:message',
      (data) => data.sessionId === forked.id,
      'fork acp:message',
    );
    expect((await getMessages(token, forked.id)).some((message) => message.content?.content?.text === 'fork-hello')).toBe(true);
  });

  it('API-SXPF2: fork 失败零残留（success=false）+ session:status removed', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:status');

    const forkEvent = waitForControllerEventMatching(
      'acp:fork',
      (data) => data.sourceSessionId === sourceId,
      'acp:fork',
    );
    const result = await gql<{ forkSession: { session: ForkedSession } }>(
      FORK,
      { input: { sessionId: sourceId } },
      token,
    );
    const forkedId = result.forkSession.session.id;
    const payload = await forkEvent;
    controller.client.emit('acp:fork:result', {
      requestId: payload.requestId,
      sessionId: forkedId,
      success: false,
      error: 'session/fork rejected',
    });

    await watcher.waitFor(
      (event) => event.sessionId === forkedId && event.status === 'removed',
      15000,
    );
    expect(await getSession(token, forkedId)).toBeNull();
    expect((await listSessions(token, controller.controllerId)).some((item) => item.id === forkedId)).toBe(false);
    // 零残留（红线）
    expect(await findPlans(forkedId)).toHaveLength(0);
    expect(await findMessages(forkedId)).toHaveLength(0);
    expect(await findSessionDoc(forkedId)).toBeNull();
    await watcher.close();
    // 源会话不受影响
    expect((await getSession(token, sourceId))!.status).toBe('idling');
  });

  it('API-SXPF2b: fork 30s 不应答超时同样零残留', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:status');

    const forkEvent = waitForControllerEventMatching(
      'acp:fork',
      (data) => data.sourceSessionId === sourceId,
      'acp:fork',
    );
    const result = await gql<{ forkSession: { session: ForkedSession } }>(
      FORK,
      { input: { sessionId: sourceId } },
      token,
    );
    const forkedId = result.forkSession.session.id;
    await forkEvent;
    // 故意不应答：等待 30s ack 超时（±2s 容差）
    await watcher.waitFor(
      (event) => event.sessionId === forkedId && event.status === 'removed',
      40000,
    );
    expect(await getSession(token, forkedId)).toBeNull();
    expect(await findPlans(forkedId)).toHaveLength(0);
    expect(await findMessages(forkedId)).toHaveLength(0);
    expect(await findSessionDoc(forkedId)).toBeNull();
    await watcher.close();
  }, 60000);

  it('API-SXPF3: 门控与越权（FORK_UNSUPPORTED / FORK_SOURCE_UNAVAILABLE / Session not found）', async () => {
    const before = (await listSessions(token, controller.controllerId)).length;

    // F9：能力不支持
    const { sessionId: unsupportedId } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.fork'],
    });
    await expect(
      gql(FORK, { input: { sessionId: unsupportedId } }, token),
    ).rejects.toMatchObject({ message: 'FORK_UNSUPPORTED' });

    // F6：源 externalSessionId 不可用
    const { sessionId: unavailableId } = await createStartedSession(token, controller);
    const mongoose = await connectDb();
    const db = mongoose.connection.db;
    if (!db) throw new Error('MONGODB_URI is required for API-SXPF3 (source unavailable)');
    await db
      .collection('sessions')
      .updateOne({ _id: new mongoose.Types.ObjectId(unavailableId) }, { $unset: { externalSessionId: '' } });
    await expect(
      gql(FORK, { input: { sessionId: unavailableId } }, token),
    ).rejects.toMatchObject({ message: 'FORK_SOURCE_UNAVAILABLE' });

    // F7：他人会话（不泄露存在性、不建档）
    const other = await createFrontUser();
    const otherController = await createFreshController(other.token);
    try {
      const { sessionId: otherSessionId } = await createStartedSession(other.token, otherController);
      await expect(
        gql(FORK, { input: { sessionId: otherSessionId } }, token),
      ).rejects.toMatchObject({ message: 'Session not found' });
      expect(otherController.received.filter((item) => item.event === 'acp:fork')).toHaveLength(0);
      // 本人会话数不变（仅新增源会话，无 fork 建档）
      const after = (await listSessions(token, controller.controllerId)).length;
      expect(after).toBe(before + 2);
    } finally {
      otherController.client.disconnect();
    }
  });

  it('API-SXPF4: 分叉隔离（消息/状态/计划互不串扰，源会话只读不变）', async () => {
    const { sessionId: sourceId } = await createStartedSession(token, controller);
    const { forked } = await forkAndAck(sourceId);
    const sourceTitleBefore = (await getSession(token, sourceId))!.title;

    controller.client.emit('acp:message', {
      sessionId: sourceId,
      message: {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'source-plan', entries: [{ content: 's', status: 'pending' }] },
      },
    });
    controller.client.emit('acp:message', {
      sessionId: forked.id,
      message: {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'fork-plan', entries: [{ content: 'f', status: 'completed' }] },
      },
    });
    await waitUntil(async () => ((await findPlans(sourceId)).length === 1 ? true : null), 'source plan');
    await waitUntil(async () => ((await findPlans(forked.id)).length === 1 ? true : null), 'fork plan');

    await sendSessionMessage(token, forked.id, 'only-in-fork');
    await gql(UPDATE_TITLE, { input: { sessionId: forked.id, title: '分叉标题' } }, token);

    expect((await findPlans(sourceId)).map((plan) => plan.planId)).toEqual(['source-plan']);
    expect((await findPlans(forked.id)).map((plan) => plan.planId)).toEqual(['fork-plan']);
    expect((await getMessages(token, forked.id)).some((message) => message.content?.content?.text === 'only-in-fork')).toBe(true);
    expect((await getMessages(token, sourceId)).some((message) => message.content?.content?.text === 'only-in-fork')).toBe(false);
    expect((await getSession(token, sourceId))!.title).toBe(sourceTitleBefore);
    expect((await getSession(token, forked.id))!.title).toBe('分叉标题');
  });
});

describe('API-SXPT 标题双向同步', () => {
  it('API-SXPT1: 平台改名即时生效 + 列表一致 + acp:set-title + 同值回执幂等', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:status');
    const setTitlePromise = waitForControllerEventMatching(
      'acp:set-title',
      (data) => data.sessionId === sessionId,
      'acp:set-title',
    );

    const result = await gql<{
      updateSessionTitle: { session: { title: string }; syncedToAgent: boolean };
    }>(UPDATE_TITLE, { input: { sessionId, title: '新标题' } }, token);
    expect(result.updateSessionTitle.syncedToAgent).toBe(true);
    expect(result.updateSessionTitle.session.title).toBe('新标题');
    expect((await getSession(token, sessionId))!.title).toBe('新标题');
    expect((await listSessions(token, controller.controllerId)).find((item) => item.id === sessionId)!.title).toBe(
      '新标题',
    );

    const payload = await setTitlePromise;
    expect(payload).toMatchObject({ sessionId, title: '新标题' });

    // 同值回执：无二次写库/无重复 title:changed（防环幂等）
    controller.client.emit('acp:set-title:result', { sessionId, success: true, title: '新标题' });
    await new Promise((r) => setTimeout(r, 500));
    expect((await getSession(token, sessionId))!.title).toBe('新标题');
    expect(watcher.events.filter((event) => event.sessionId === sessionId && event.title)).toHaveLength(0);
    await watcher.close();
  });

  it('API-SXPT2: Agent 归一化值收敛展示 + SSE title:changed', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const ssePromise = collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (events) => events.some((event) => event.type === 'title:changed'),
      15000,
    );
    await new Promise((r) => setTimeout(r, 400));

    const setTitlePromise = waitForControllerEventMatching(
      'acp:set-title',
      (data) => data.sessionId === sessionId,
      'acp:set-title',
    );
    const result = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId, title: '请求标题' } },
      token,
    );
    expect(result.updateSessionTitle.syncedToAgent).toBe(true);
    await setTitlePromise;

    controller.client.emit('acp:set-title:result', {
      sessionId,
      success: true,
      title: '  Agent 归一标题  ',
    });
    const events = await ssePromise;
    const titleEvent = events.find((event) => event.type === 'title:changed')!;
    expect(titleEvent.data).toEqual({ sessionId, title: 'Agent 归一标题' });
    expect((await getSession(token, sessionId))!.title).toBe('Agent 归一标题');
  });

  it('API-SXPT3: 校验文案逐字 + 能力不支持短路 + Agent 失败/不应答不阻断 + 越权', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    await expect(
      gql(UPDATE_TITLE, { input: { sessionId, title: '   ' } }, token),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });
    await expect(
      gql(UPDATE_TITLE, { input: { sessionId, title: 'x'.repeat(201) } }, token),
    ).rejects.toMatchObject({ message: 'title must be 1-200 characters' });

    // 能力不支持：syncedToAgent=false 且短路无 RPC
    const { sessionId: unsupportedId } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.setTitle'],
    });
    const result = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId: unsupportedId, title: '平台标题' } },
      token,
    );
    expect(result.updateSessionTitle.syncedToAgent).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(
      controller.received.filter(
        (item) => item.event === 'acp:set-title' && item.data.sessionId === unsupportedId,
      ),
    ).toHaveLength(0);
    expect((await getSession(token, unsupportedId))!.title).toBe('平台标题');

    // Agent 失败：平台改名保持生效、GraphQL 无错误
    const { sessionId: failingId } = await createStartedSession(token, controller);
    const setTitlePromise = waitForControllerEventMatching(
      'acp:set-title',
      (data) => data.sessionId === failingId,
      'acp:set-title',
    );
    const failed = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId: failingId, title: '保持生效' } },
      token,
    );
    expect(failed.updateSessionTitle.syncedToAgent).toBe(true);
    await setTitlePromise;
    controller.client.emit('acp:set-title:result', {
      sessionId: failingId,
      success: false,
      error: 'rejected',
    });

    // 不应答：立即返回、平台改名已生效、无超时错误
    const { sessionId: silentId } = await createStartedSession(token, controller);
    const silent = await gql<{ updateSessionTitle: { syncedToAgent: boolean } }>(
      UPDATE_TITLE,
      { input: { sessionId: silentId, title: '静默标题' } },
      token,
    );
    expect(silent.updateSessionTitle.syncedToAgent).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect((await getSession(token, failingId))!.title).toBe('保持生效');
    expect((await getSession(token, silentId))!.title).toBe('静默标题');

    // 他人会话：Session not found 逐字，不泄露存在性
    const other = await createFrontUser();
    const otherController = await createFreshController(other.token);
    try {
      const { sessionId: otherSessionId } = await createStartedSession(other.token, otherController);
      await expect(
        gql(UPDATE_TITLE, { input: { sessionId: otherSessionId, title: '越权' } }, token),
      ).rejects.toMatchObject({ message: 'Session not found' });
      expect((await getSession(other.token, otherSessionId))!.title).not.toBe('越权');
      expect(otherController.received.filter((item) => item.event === 'acp:set-title')).toHaveLength(0);
    } finally {
      otherController.client.disconnect();
    }
  });
});

describe('API-SXPS systemPrompt', () => {
  it('API-SXPS1: 透传 canonical append 纯文本单块 + 快照落库/回读', async () => {
    const { sessionId, startPayload } = await createStartedSession(token, controller, {
      systemPrompt: '  角色设定  ',
    });
    expect(startPayload.systemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: '角色设定' }],
    });
    expect((await getSession(token, sessionId))!.systemPrompt).toBe('角色设定');
    const doc = await findSessionDoc(sessionId);
    expect(doc?.systemPrompt).toBe('角色设定');
  });

  it('API-SXPS1b: 空串视为未填（载荷无 systemPrompt、快照 null）', async () => {
    const { sessionId, startPayload } = await createStartedSession(token, controller, {
      systemPrompt: '   ',
    });
    expect(startPayload.systemPrompt).toBeUndefined();
    expect((await getSession(token, sessionId))!.systemPrompt).toBeNull();
  });

  it('API-SXPS2: 32,001 字符校验 + 能力未声明仍可建会话（门控在 bridge）', async () => {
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

    // 能力未声明：agent-api/controller-api 仅校验与透传，会话创建成功；
    // session/new 是否携带由 agent-controller bridge 门控（单测 T-SXPADP7b 覆盖）。
    const { sessionId, startPayload } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.systemPrompt'],
      systemPrompt: 'unsupported-agent-prompt',
    });
    expect((await getSession(token, sessionId))!.status).toBe('idling');
    // 记录 API 层透传事实（门控层级说明）
    expect(startPayload.systemPrompt).toBeDefined();
  });

  it('API-SXPS3: Agent 拒绝 → 状态收敛无半初始化 + 明文泄露红线扫描', async () => {
    const sentinel = `SXP-SECRET-PROMPT-${Date.now()}`;
    const statusWatcher = await watchRedis('session:status');
    const messageWatcher = await watchRedis('session:message');

    const { sessionId, startPayload } = await createPendingSession(token, controller, {
      systemPrompt: sentinel,
    });
    // 允许面：fake 捕获的 acp:start 载荷携带 canonical systemPrompt
    expect(startPayload.systemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: sentinel }],
    });
    controller.client.emit('acp:start:result', {
      requestId: startPayload.requestId,
      sessionId,
      success: false,
      error: `systemPrompt rejected: ${sentinel}`,
    });

    const converged = await waitUntil(async () => {
      const current = await getSession(token, sessionId);
      return current && current.status !== 'creating' && current.status !== 'connecting' ? current : null;
    }, 'start failure convergence', 15000);
    // 实现口径：Agent 显式拒绝 → 会话保留为 ended（状态收敛，非半初始化）
    expect(['ended', 'removed']).toContain(converged!.status);
    const doc = await findSessionDoc(sessionId);
    if (doc) expect(['ended', 'removed']).toContain(String(doc.status));

    // 红线：日志面之外的 status/message/SSE/列表回读不含明文
    await new Promise((r) => setTimeout(r, 400));
    const statusPayloads = JSON.stringify(statusWatcher.events.filter((event) => event.sessionId === sessionId));
    const messagePayloads = JSON.stringify(messageWatcher.events.filter((event) => event.sessionId === sessionId));
    expect(statusPayloads).not.toContain(sentinel);
    expect(messagePayloads).not.toContain(sentinel);
    await statusWatcher.close();
    await messageWatcher.close();

    const session = await getSession(token, sessionId);
    if (session) {
      expect(JSON.stringify(session)).toContain(sentinel); // 快照回读允许（spec §3 允许面）
      const events = await collectSseEventsUntil(
        sessionStreamUrl(sessionId, token),
        (items) => items.some((event) => event.type === 'history' || event.type === 'status'),
        10000,
      );
      const ssePayloads = JSON.stringify(events.filter((event) => event.type !== 'message'));
      expect(ssePayloads).not.toContain(sentinel);
    }
    // 列表回读（默认字段）不含明文
    const listPayload = JSON.stringify(await listSessions(token, controller.controllerId));
    expect(listPayload).not.toContain(sentinel);
    // 消息/计划零残留（不派生含明文的助手文本）
    expect(JSON.stringify(await getMessages(token, sessionId))).not.toContain(sentinel);
    expect(JSON.stringify(await findPlans(sessionId))).not.toContain(sentinel);
  });
});
