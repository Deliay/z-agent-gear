import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
}

const CREATE_KEY = `mutation CreateControllerKey($input: CreateKeyInput!) { createControllerKey(input: $input) { key { id name } rawKey } }`;
const CREATE_WORKSPACE = `mutation CreateWorkspace($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id controllerId path } }`;
const CREATE_SESSION = `mutation CreateSession($input: CreateSessionInput!) { createSession(input: $input) { session { id status acpServerType cwd worktreePath } } }`;
const SESSION_QUERY = `query Session($id: ID!) { session(id: $id) { id status externalSessionId } }`;
const SEND_MESSAGE = `mutation Send($sessionId: ID!, $content: String!) { sendSessionMessage(sessionId: $sessionId, content: $content) { id sessionId direction type checkpointId reverted } }`;
const SESSION_MESSAGES = `query Messages($sessionId: ID!) { sessionMessages(sessionId: $sessionId) { id direction type checkpointId reverted content } }`;
const SESSION_CHECKPOINTS = `query Checkpoints($sessionId: ID!) { sessionCheckpoints(sessionId: $sessionId) { id sessionId turnMessageId turnSeq commitSha treeSha baseHeadSha changedFilesCount partial skippedPaths isPreRevert revertMode undoneAt createdAt } }`;
const PREVIEW_REVERT = `query Preview($sessionId: ID!, $checkpointId: ID!) { previewCheckpointRevert(sessionId: $sessionId, checkpointId: $checkpointId) { files { path changeType } modifiedCount addedCount deletedCount partial skippedPaths headAdvanced commitsSince } }`;
const REVERT = `mutation Revert($sessionId: ID!, $checkpointId: ID!, $mode: CheckpointRevertMode!) { revertSessionToCheckpoint(sessionId: $sessionId, checkpointId: $checkpointId, mode: $mode) { success preRevertCheckpointId restoredPromptText error } }`;
const UNDO = `mutation Undo($sessionId: ID!, $preRevertCheckpointId: ID!) { undoCheckpointRevert(sessionId: $sessionId, preRevertCheckpointId: $preRevertCheckpointId) }`;
const DELETE_SESSION = `mutation Delete($id: ID!) { deleteSession(id: $id) }`;

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openSse(sessionId: string, token: string) {
  const controller = new AbortController();
  const res = await fetch(`${AGENT_API_BASE}/api/session/${sessionId}/stream`, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'identity' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const readUntil = async (predicate: (event: any) => boolean, timeoutMs = 10_000): Promise<any> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        if (predicate(event)) return event;
      }
    }
    return null;
  };
  return { controller, readUntil };
}

interface FakeController {
  socket: ClientSocket;
  controllerId: string;
  acpMessages: Array<{ sessionId: string; message: Record<string, unknown> }>;
  previewPayloads: Array<Record<string, unknown>>;
  revertPayloads: Array<Record<string, unknown>>;
  rebuildPayloads: Array<Record<string, unknown>>;
  prunePayloads: Array<Record<string, unknown>>;
  resumePayloads: Array<Record<string, unknown>>;
  rebuildFail: boolean;
  revertFail: boolean;
}

describe('轮次级 Git Checkpoint 与一键回滚 API（API-CK）', () => {
  let user: FrontUser;
  let otherUser: FrontUser;
  let controller: FakeController;
  let controllerId = '';
  let workspaceId = '';
  let workspacePath = '';
  let sessionId = '';
  let otherSessionId = '';
  let checkpointId = '';
  let preRevertId = '';

  async function query<T>(gql: string, variables: Record<string, unknown>, token = user.token) {
    const res = await gqlRequest(gql, variables, token);
    return (await res.json()) as { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };
  }

  async function waitSessionIdling(id: string, token = user.token): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const body = await query<{ session: { status: string } }>(SESSION_QUERY, { id }, token);
      if (body.data?.session.status === 'idling') return;
      await sleep(250);
    }
    throw new Error('session did not reach idling');
  }

  async function createWorkspace(token: string, path: string): Promise<string> {
    const body = await query<{ createWorkspace: { id: string } }>(
      CREATE_WORKSPACE,
      { input: { controllerId, path } },
      token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    return body.data!.createWorkspace.id;
  }

  async function createSessionFor(targetWorkspaceId: string, token: string): Promise<string> {
    const body = await query<{ createSession: { session: { id: string } } }>(
      CREATE_SESSION,
      { input: { controllerId, acpServerType: 'opencode', workspaceId: targetWorkspaceId } },
      token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const id = body.data!.createSession.session.id;
    await waitSessionIdling(id, token);
    return id;
  }

  async function registerFakeController(token: string): Promise<FakeController> {
    const keyBody = await query<{ createControllerKey: { rawKey: string } }>(
      CREATE_KEY,
      { input: { name: `ck-${Date.now()}`, type: 'local' } },
      token,
    );
    const rawKey = keyBody.data!.createControllerKey.rawKey;
    const socket = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    socket.emit('register', { key: rawKey, hostname: `ck-host-${Date.now()}`, version: '2.0.0' });
    const registered = await waitForEvent<{ controllerId: string }>(socket, 'registered');

    const fake: FakeController = {
      socket,
      controllerId: registered.controllerId,
      acpMessages: [],
      previewPayloads: [],
      revertPayloads: [],
      rebuildPayloads: [],
      prunePayloads: [],
      resumePayloads: [],
      rebuildFail: false,
      revertFail: false,
    };

    socket.on('acp:check', (payload: { requestId: string }) => {
      socket.emit('acp:check:result', {
        requestId: payload.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });
    socket.on('git:check', (payload: { requestId: string }) => {
      socket.emit('git:check:result', {
        requestId: payload.requestId,
        success: true,
        isGitRepo: true,
        currentBranch: 'main',
        branches: ['main'],
        defaultBranch: 'main',
        topLevel: workspacePath || '/tmp/ck-ws',
      });
    });
    socket.on('acp:start', (payload: Record<string, unknown>) => {
      socket.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: 'ext_old',
        modes: [],
        availableModels: [],
        configOptions: [],
        capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.0.0' } },
      });
    });
    socket.on('acp:resume', (payload: Record<string, unknown>) => {
      fake.resumePayloads.push(payload);
      socket.emit('acp:resume:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: payload.externalSessionId ?? 'ext_old',
        modes: [],
        availableModels: [],
        configOptions: [],
      });
    });
    socket.on('acp:message', (payload: { sessionId: string; message: Record<string, unknown> }) => {
      fake.acpMessages.push(payload);
    });
    socket.on('git:checkpoint:preview', (payload: Record<string, unknown>) => {
      fake.previewPayloads.push(payload);
      socket.emit('git:checkpoint:preview:result', {
        requestId: payload.requestId,
        success: true,
        files: [
          { path: 'src/a.ts', changeType: 'modified' },
          { path: 'src/b.ts', changeType: 'added' },
          { path: 'src/c.ts', changeType: 'deleted' },
        ],
        modifiedCount: 1,
        addedCount: 1,
        deletedCount: 1,
        partial: true,
        skippedPaths: ['big.bin'],
        headAdvanced: true,
        commitsSince: 2,
      });
    });
    socket.on('git:checkpoint:revert', (payload: Record<string, unknown>) => {
      fake.revertPayloads.push(payload);
      if (fake.revertFail) {
        socket.emit('git:checkpoint:revert:result', {
          requestId: payload.requestId,
          success: false,
          error: 'disk restore failed',
        });
        return;
      }
      const wantsPreRevert = payload.skipPreRevert !== true;
      socket.emit('git:checkpoint:revert:result', {
        requestId: payload.requestId,
        success: true,
        revertedFileCount: 3,
        ...(wantsPreRevert
          ? {
              preRevert: {
                turnSeq: 99,
                commitSha: 'pre-commit',
                treeSha: 'pre-tree',
                baseHeadSha: 'base',
                changedFilesCount: 2,
                partial: false,
              },
            }
          : {}),
      });
    });
    socket.on('git:checkpoint:prune', (payload: Record<string, unknown>) => {
      fake.prunePayloads.push(payload);
      socket.emit('git:checkpoint:prune:result', {
        requestId: payload.requestId,
        success: true,
        prunedCount: 0,
      });
    });
    socket.on('acp:rebuild', (payload: Record<string, unknown>) => {
      fake.rebuildPayloads.push(payload);
      if (fake.rebuildFail) {
        socket.emit('acp:rebuild:result', {
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          success: false,
          error: 'spawn failed',
        });
        return;
      }
      socket.emit('acp:rebuild:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        acpSessionId: 'ext_new',
      });
    });

    return fake;
  }

  async function reportCreated(turnMessageId?: string, overrides: Record<string, unknown> = {}) {
    controller.socket.emit('git:checkpoint:created', {
      sessionId,
      path: workspacePath,
      turnSeq: 1,
      commitSha: 'commit-1',
      treeSha: 'tree-1',
      baseHeadSha: 'base-1',
      changedFilesCount: 2,
      partial: false,
      skippedPaths: [],
      ...(turnMessageId ? { turnMessageId } : {}),
      ...overrides,
    });
  }

  async function waitForCheckpoint(turnSeq = 1): Promise<Record<string, unknown> | null> {
    if (!MONGODB_URI) return null;
    const collection = mongoose.connection.collection('sessioncheckpoints');
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const doc = await collection.findOne({ sessionId: new mongoose.Types.ObjectId(sessionId), turnSeq });
      if (doc) return doc as unknown as Record<string, unknown>;
      await sleep(100);
    }
    return null;
  }

  beforeAll(async () => {
    user = await createFrontUser();
    otherUser = await createFrontUser();
    if (MONGODB_URI) {
      await mongoose.connect(MONGODB_URI, {
        tlsAllowInvalidCertificates: true,
        serverSelectionTimeoutMS: 10_000,
      });
    }
    controller = await registerFakeController(user.token);
    controllerId = controller.controllerId;
    workspacePath = `/tmp/ck-ws-${Date.now()}`;
    workspaceId = await createWorkspace(user.token, workspacePath);
    sessionId = await createSessionFor(workspaceId, user.token);

    // 另一个用户独立会话（归属校验用）
    const otherController = await registerFakeController(otherUser.token);
    const otherWs = await createWorkspace(otherUser.token, `/tmp/ck-other-${Date.now()}`);
    otherSessionId = await createSessionFor(otherWs, otherUser.token);
    expect(otherController.controllerId).toBeTruthy();
  }, 120_000);

  afterAll(async () => {
    if (sessionId) await query(DELETE_SESSION, { id: sessionId }).catch(() => {});
    if (otherSessionId) await query(DELETE_SESSION, { id: otherSessionId }, otherUser.token).catch(() => {});
    controller?.socket.disconnect();
    if (MONGODB_URI) await mongoose.disconnect();
  });

  it('API-CK1 轮次捕获黄金路径：checkpointTurnId → 落库 → 回写 checkpointId → SSE created 含 id', async () => {
    const sse = await openSse(sessionId, user.token);
    const sent = await query<{ sendSessionMessage: { id: string } }>(SEND_MESSAGE, {
      sessionId,
      content: '第一轮问题',
    });
    expect(sent.errors).toBeUndefined();
    const inputId = sent.data!.sendSessionMessage.id;

    for (let attempt = 0; attempt < 50 && controller.acpMessages.length === 0; attempt += 1) {
      await sleep(100);
    }
    const payload = controller.acpMessages.at(-1)!;
    expect(payload.message.checkpointTurnId).toBe(inputId);

    await reportCreated(inputId);
    const doc = await waitForCheckpoint(1);
    expect(doc).toBeTruthy();
    expect(doc).toMatchObject({
      turnSeq: 1,
      commitSha: 'commit-1',
      treeSha: 'tree-1',
      baseHeadSha: 'base-1',
      changedFilesCount: 2,
      partial: false,
      isPreRevert: false,
      revertMode: null,
      undoneAt: null,
    });

    if (MONGODB_URI) {
      const message = await mongoose.connection
        .collection('acpmessages')
        .findOne({ _id: new mongoose.Types.ObjectId(inputId) });
      expect(String(message?.checkpointId)).toBe(String(doc!._id));
    }

    const listed = await query<{ sessionCheckpoints: Array<Record<string, unknown>> }>(
      SESSION_CHECKPOINTS,
      { sessionId },
    );
    expect(listed.errors).toBeUndefined();
    const cp = listed.data!.sessionCheckpoints.find((entry) => entry.turnSeq === 1)!;
    expect(cp.turnMessageId).toBe(inputId);
    checkpointId = String(cp.id);

    const event = await sse.readUntil((e) => e.type === 'checkpoint:changed' && e.data?.event === 'created');
    expect(event?.data.checkpoint.id).toBeTruthy();
    expect(event?.data.checkpoint.turnMessageId).toBe(inputId);
    sse.controller.abort();
  });

  it('API-CK26 重复上报幂等：同 turnSeq 二次投递仅一条文档与一条 SSE 信封', async () => {
    if (!MONGODB_URI) return;
    await reportCreated(undefined, { turnSeq: 2, commitSha: 'commit-2', treeSha: 'tree-2' });
    expect(await waitForCheckpoint(2)).toBeTruthy();
    await reportCreated(undefined, { turnSeq: 2, commitSha: 'commit-2', treeSha: 'tree-2' });
    await sleep(800);
    const count = await mongoose.connection.collection('sessioncheckpoints').countDocuments({
      sessionId: new mongoose.Types.ObjectId(sessionId),
      turnSeq: 2,
    });
    expect(count).toBe(1);
  });

  it('API-CK6 预览：载荷含 commitSha/baseHeadSha，返回字段逐字', async () => {
    const body = await query<{ previewCheckpointRevert: Record<string, unknown> }>(PREVIEW_REVERT, {
      sessionId,
      checkpointId,
    });
    expect(body.errors).toBeUndefined();
    const preview = body.data!.previewCheckpointRevert as {
      files: Array<{ path: string; changeType: string }>;
      modifiedCount: number;
      addedCount: number;
      deletedCount: number;
      partial: boolean;
      skippedPaths: string[];
      headAdvanced: boolean;
      commitsSince: number;
    };
    expect(preview.files.map((file) => file.changeType)).toEqual(['modified', 'added', 'deleted']);
    expect(preview).toMatchObject({
      modifiedCount: 1,
      addedCount: 1,
      deletedCount: 1,
      partial: true,
      skippedPaths: ['big.bin'],
      headAdvanced: true,
      commitsSince: 2,
    });
    const payload = controller.previewPayloads.at(-1)!;
    expect(payload).toMatchObject({
      sessionId,
      path: workspacePath,
      treeSha: 'tree-1',
      commitSha: 'commit-1',
      baseHeadSha: 'base-1',
    });
  });

  it('API-CK9 归属：他人会话统一 Session not found', async () => {
    const body = await query(SESSION_CHECKPOINTS, { sessionId: otherSessionId });
    expect(body.errors?.[0].message).toBe('Session not found');
    const preview = await query(PREVIEW_REVERT, { sessionId: otherSessionId, checkpointId });
    expect(preview.errors?.[0].message).toBe('Session not found');
    const revert = await query(REVERT, {
      sessionId: otherSessionId,
      checkpointId,
      mode: 'CODE_ONLY',
    });
    expect(revert.errors?.[0].message).toBe('Session not found');
  });

  it('API-CK13 CODE_ONLY：revert RPC + pre-revert 落库 + notice + 消息零标记', async () => {
    const body = await query<{ revertSessionToCheckpoint: Record<string, unknown> }>(REVERT, {
      sessionId,
      checkpointId,
      mode: 'CODE_ONLY',
    });
    expect(body.errors).toBeUndefined();
    const payload = body.data!.revertSessionToCheckpoint;
    expect(payload).toMatchObject({
      success: true,
      restoredPromptText: '第一轮问题',
      error: null,
    });
    expect(payload.preRevertCheckpointId).toBeTruthy();
    preRevertId = String(payload.preRevertCheckpointId);

    const revertPayload = controller.revertPayloads.at(-1)!;
    expect(revertPayload).toMatchObject({
      sessionId,
      treeSha: 'tree-1',
      commitSha: 'commit-1',
      baseHeadSha: 'base-1',
    });
    expect(revertPayload.skipPreRevert).toBeUndefined();

    if (MONGODB_URI) {
      const pre = await mongoose.connection.collection('sessioncheckpoints').findOne({
        _id: new mongoose.Types.ObjectId(preRevertId),
      });
      expect(pre).toMatchObject({ isPreRevert: true, revertMode: 'CODE_ONLY', turnMessageId: null });
      const notice = await mongoose.connection.collection('acpmessages').findOne({
        sessionId: new mongoose.Types.ObjectId(sessionId),
        type: 'notice',
      });
      expect(notice).toBeTruthy();
      const reverted = await mongoose.connection.collection('acpmessages').countDocuments({
        sessionId: new mongoose.Types.ObjectId(sessionId),
        reverted: true,
      });
      expect(reverted).toBe(0);
    }
  });

  it('API-CK14 还原失败：不抛 GraphQL 错误，success=false + error 透传', async () => {
    controller.revertFail = true;
    try {
      const body = await query<{ revertSessionToCheckpoint: Record<string, unknown> }>(REVERT, {
        sessionId,
        checkpointId,
        mode: 'CODE_ONLY',
      });
      expect(body.errors).toBeUndefined();
      expect(body.data!.revertSessionToCheckpoint).toMatchObject({
        success: false,
        error: 'disk restore failed',
        preRevertCheckpointId: null,
      });
    } finally {
      controller.revertFail = false;
    }
  });

  it('API-CK15 撤销回滚：以 pre-revert 还原（skipPreRevert=true）+ undoneAt + undo 校验', async () => {
    const body = await query<{ undoCheckpointRevert: boolean }>(UNDO, {
      sessionId,
      preRevertCheckpointId: preRevertId,
    });
    expect(body.errors).toBeUndefined();
    expect(body.data!.undoCheckpointRevert).toBe(true);

    const undoPayload = controller.revertPayloads.at(-1)!;
    expect(undoPayload).toMatchObject({ treeSha: 'pre-tree', skipPreRevert: true });

    if (MONGODB_URI) {
      const pre = await mongoose.connection.collection('sessioncheckpoints').findOne({
        _id: new mongoose.Types.ObjectId(preRevertId),
      });
      expect(pre?.undoneAt).toBeTruthy();
    }

    const again = await query(UNDO, { sessionId, preRevertCheckpointId: preRevertId });
    expect(again.errors?.[0].message).toBe('checkpoint not found');
  });

  it('API-CK17 回滚代码与对话：目标轮次及其后 reverted + 全量配置热重建 + externalSessionId 切换 + 不写 ended', async () => {
    // 目标轮次之前再构造一轮，用于上下文装配口径
    const before = await query<{ sendSessionMessage: { id: string } }>(SEND_MESSAGE, {
      sessionId,
      content: '更早的问题',
    });
    expect(before.errors).toBeUndefined();

    const body = await query<{ revertSessionToCheckpoint: Record<string, unknown> }>(REVERT, {
      sessionId,
      checkpointId,
      mode: 'CODE_AND_CONVERSATION',
    });
    expect(body.errors).toBeUndefined();
    expect(body.data!.revertSessionToCheckpoint).toMatchObject({
      success: true,
      restoredPromptText: '第一轮问题',
    });

    const rebuild = controller.rebuildPayloads.at(-1)!;
    expect(rebuild).toMatchObject({
      sessionId,
      serverType: 'opencode',
      cwd: workspacePath,
    });
    expect(rebuild).toHaveProperty('context');

    if (MONGODB_URI) {
      const docs = await mongoose.connection.collection('acpmessages').find({
        sessionId: new mongoose.Types.ObjectId(sessionId),
        reverted: true,
      }).toArray();
      expect(docs.length).toBeGreaterThan(0);
      const session = await mongoose.connection.collection('sessions').findOne({
        _id: new mongoose.Types.ObjectId(sessionId),
      });
      expect(session?.externalSessionId).toBe('ext_new');
      expect(session?.status).not.toBe('ended');
    }
  });

  it('API-CK19 重建失败零分裂：回退 pre-revert + 目标范围 reverted=false + 旧 externalSessionId 保留', async () => {
    if (!MONGODB_URI) return;
    controller.rebuildFail = true;
    try {
      const body = await query<{ revertSessionToCheckpoint: Record<string, unknown> }>(REVERT, {
        sessionId,
        checkpointId,
        mode: 'CODE_AND_CONVERSATION',
      });
      expect(body.errors).toBeUndefined();
      expect(body.data!.revertSessionToCheckpoint).toMatchObject({ success: false });

      const fallback = controller.revertPayloads.at(-1)!;
      expect(fallback).toMatchObject({ skipPreRevert: true, treeSha: 'pre-tree' });
      await sleep(500);

      const session = await mongoose.connection.collection('sessions').findOne({
        _id: new mongoose.Types.ObjectId(sessionId),
      });
      expect(session?.externalSessionId).not.toBe('ext_new');
      const stillReverted = await mongoose.connection.collection('acpmessages').countDocuments({
        sessionId: new mongoose.Types.ObjectId(sessionId),
        reverted: true,
      });
      expect(stillReverted).toBe(0);
    } finally {
      controller.rebuildFail = false;
    }
  });

  it('API-CK24 AcpMessage 输出 checkpointId/reverted 字段', async () => {
    const body = await query<{ sessionMessages: Array<Record<string, unknown>> }>(SESSION_MESSAGES, {
      sessionId,
    });
    expect(body.errors).toBeUndefined();
    const messages = body.data!.sessionMessages;
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) {
      expect(message).toHaveProperty('checkpointId');
      expect(message).toHaveProperty('reverted');
    }
  });
});
