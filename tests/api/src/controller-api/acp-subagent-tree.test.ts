import { describe, it, expect, beforeAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser } from '../support/front-users.js';
import { FEATURE_IDS } from '../../../../packages/agent-controller/src/acp/capabilities.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(AGENT_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
}

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { rawKey key { id } }
  }
`;
const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;
const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;
const GET_SUBAGENTS = `
  query GetSubagents($id: ID!) {
    sessionSubagents(sessionId: $id) {
      id
      sessionId
      subagentId
      parentSubagentId
      path
      title
      description
      state
      stopReason
      cancelSupported
      toolCallId
      startedAt
      endedAt
      updatedAt
    }
  }
`;
const GET_MESSAGES = `
  query GetMessages($id: ID!, $subagentId: String) {
    sessionMessages(sessionId: $id, subagentId: $subagentId) {
      id
      messageId
      direction
      type
      subagentId
      subagentPath
    }
  }
`;
const GET_INTERACTIONS = `
  query GetInteractions($id: ID!) {
    sessionInteractions(sessionId: $id) {
      interactionId
      kind
      status
      subagentId
      toolCallId
      message
    }
  }
`;
const GET_SESSION = `
  query GetSession($id: ID!) {
    session(id: $id) {
      id
      features { id status detail }
      agentCapabilities { raw }
    }
  }
`;

let authToken = '';

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function createController(): Promise<{ controllerId: string; client: ClientSocket }> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `sag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    authToken,
  );
  const rawKey = (await keyRes.json()).data.createControllerKey.rawKey;
  const client = createClient();
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', { key: rawKey, hostname: 'sag-controller', version: '2.0.0' });
  const data = await registered;
  return { controllerId: data.controllerId, client };
}

async function createSession(
  client: ClientSocket,
  controllerId: string,
  capabilities?: Record<string, unknown>,
): Promise<string> {
  const wsRes = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/sag-${Date.now()}` } },
    authToken,
  );
  const workspaceId = (await wsRes.json()).data.createWorkspace.id;
  const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start');
  const sessionRes = await gqlRequest(
    CREATE_SESSION,
    { input: { controllerId, acpServerType: 'opencode', workspaceId } },
    authToken,
  );
  const sessionId = (await sessionRes.json()).data.createSession.session.id;
  const startData = await startEvent;
  client.emit('acp:start:result', {
    requestId: startData.requestId,
    sessionId,
    success: true,
    externalSessionId: 'acp-main',
    ...(capabilities ? { capabilities } : {}),
  });
  await sleep(400);
  return sessionId;
}

function makeCapabilities(
  overrides: Record<string, 'supported' | 'partial' | 'unsupported'> = {},
): Record<string, unknown> {
  return {
    protocolVersion: 1,
    agentInfo: { name: 'OpenCode', version: '2.0.31' },
    features: FEATURE_IDS.map((id) => ({
      id,
      status: overrides[id] ?? 'supported',
      detail: overrides[id] === 'unsupported' ? `未声明 ${id}` : null,
    })),
    raw: {
      agentCapabilities: { subagents: {} },
      authMethods: [],
      clientCapabilities: { subagents: {} },
    },
  };
}

function emitUpdate(
  client: ClientSocket,
  sessionId: string,
  update: Record<string, unknown>,
  scopeSessionId?: string,
) {
  client.emit('acp:message', {
    sessionId,
    message: update,
    ...(scopeSessionId ? { scopeSessionId } : {}),
  });
}

async function getSubagents(sessionId: string): Promise<Array<Record<string, unknown>>> {
  return (await (await gqlRequest(GET_SUBAGENTS, { id: sessionId }, authToken)).json())
    .data.sessionSubagents;
}

async function getMessages(
  sessionId: string,
  subagentId?: string,
): Promise<Array<Record<string, unknown>>> {
  return (await (
    await gqlRequest(GET_MESSAGES, { id: sessionId, subagentId }, authToken)
  ).json()).data.sessionMessages;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('timeout waiting for condition');
}

describe('controller-api 原生 Subagent 子会话树 API（API-SAG）', () => {
  beforeAll(async () => {
    const frontUser = await createFrontUser();
    authToken = frontUser.token;
    expect(authToken).toBeTruthy();
  });

  it('API-SAG1/2: announce/patch/终态与嵌套 path', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: '子会话 1',
      description: 'desc-1',
      capabilities: { cancel: true },
      state: { state: 'running' },
      cwd: '/tmp/work',
      _meta: { toolCallId: 'tc-anchor' },
    }, 'acp-main');

    const root = await waitFor(async () => (await getSubagents(sessionId))[0]);
    expect(root).toMatchObject({
      subagentId: 'sub-1',
      parentSubagentId: null,
      path: ['sub-1'],
      title: '子会话 1',
      description: 'desc-1',
      cancelSupported: true,
      state: 'running',
      toolCallId: 'tc-anchor',
    });
    expect(root.startedAt).toBeTruthy();

    // patch：缺省不变 + null 清除 + state 替换
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: null,
      state: { state: 'requires_action' },
    }, 'acp-main');
    await waitFor(async () => {
      const node = (await getSubagents(sessionId))[0];
      return node.state === 'requires_action' ? node : null;
    });
    const patched = (await getSubagents(sessionId))[0];
    expect(patched.title).toBeNull();
    expect(patched.description).toBe('desc-1');

    // 终态收敛
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'idle', stopReason: 'cancelled' },
    }, 'acp-main');
    const terminal = await waitFor(async () => {
      const node = (await getSubagents(sessionId))[0];
      return node.state === 'idle' ? node : null;
    });
    expect(terminal.stopReason).toBe('cancelled');
    expect(terminal.endedAt).toBeTruthy();

    // 嵌套：sub-2 的 scope = sub-1
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-2',
      title: '子会话 2',
      state: { state: 'running' },
    }, 'sub-1');
    const nested = await waitFor(async () => {
      const nodes = await getSubagents(sessionId);
      return nodes.find((node) => node.subagentId === 'sub-2');
    });
    expect(nested).toMatchObject({
      parentSubagentId: 'sub-1',
      path: ['sub-1', 'sub-2'],
    });

    client.disconnect();
  });

  it('API-SAG1b: 同态重复幂等（updatedAt 不变）与终态复活（endedAt 清除）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-idem',
      title: '幂等节点',
      state: { state: 'running' },
    }, 'acp-main');

    const announced = await waitFor(async () => (await getSubagents(sessionId))[0]);
    const updatedAt = announced.updatedAt;

    // 同态重复：不产生二次副作用（updatedAt/endedAt/state 均不变）
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-idem',
      state: { state: 'running' },
    }, 'acp-main');
    await sleep(600);
    const repeated = (await getSubagents(sessionId))[0];
    expect(repeated.updatedAt).toBe(updatedAt);
    expect(repeated.title).toBe('幂等节点');
    expect(repeated.state).toBe('running');
    expect(repeated.endedAt).toBeNull();

    // 终态：写 endedAt + stopReason
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-idem',
      state: { state: 'idle', stopReason: 'end_turn' },
    }, 'acp-main');
    const terminal = await waitFor(async () => {
      const node = (await getSubagents(sessionId))[0];
      return node.state === 'idle' ? node : null;
    });
    expect(terminal.endedAt).toBeTruthy();
    expect(terminal.stopReason).toBe('end_turn');

    // 复活：state 回到 running 时清除 endedAt
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-idem',
      state: { state: 'running' },
    }, 'acp-main');
    const revived = await waitFor(async () => {
      const node = (await getSubagents(sessionId))[0];
      return node.state === 'running' ? node : null;
    });
    expect(revived.endedAt).toBeNull();
    expect(revived.stopReason).toBeNull();

    client.disconnect();
  });

  it('API-SAG2c: 未知父 scope 挂根（parentSubagentId=null，path=自身）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-orphan',
      title: '孤立节点',
      state: { state: 'running' },
    }, 'ghost-parent');

    const orphan = await waitFor(async () => (await getSubagents(sessionId))[0]);
    expect(orphan).toMatchObject({
      subagentId: 'sub-orphan',
      parentSubagentId: null,
      path: ['sub-orphan'],
      state: 'running',
    });

    client.disconnect();
  });

  it('API-SAG2b: 主会话通知 scope（=主 ACP id）归主消息流，不产生幻影子会话', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-main-scope',
      content: [{ type: 'text', text: 'main with scope' }],
    }, 'acp-main');

    const main = await waitFor(async () => {
      const rows = await getMessages(sessionId);
      return rows.find((message) => message.messageId === 'm-main-scope');
    });
    expect(main).toMatchObject({ subagentId: null, subagentPath: [] });
    expect(await getSubagents(sessionId)).toEqual([]);

    client.disconnect();
  });

  it('API-SAG3: 乱序占位（scope 消息先于 announce）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-early',
      content: [{ type: 'text', text: 'early' }],
    }, 'sub-early');

    const placeholder = await waitFor(async () => (await getSubagents(sessionId))[0]);
    expect(placeholder).toMatchObject({ subagentId: 'sub-early', state: null, title: null });
    const startedAt = placeholder.startedAt;

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-early',
      title: '迟到的子会话',
      state: { state: 'running' },
    }, 'acp-main');
    const announced = await waitFor(async () => {
      const node = (await getSubagents(sessionId))[0];
      return node.title === '迟到的子会话' ? node : null;
    });
    expect(announced.startedAt).toBe(startedAt);
    expect(announced.state).toBe('running');

    const childMessages = await getMessages(sessionId, 'sub-early');
    expect(childMessages.map((message) => message.messageId)).toContain('m-early');

    client.disconnect();
  });

  it('API-SAG4/5: 归属四级与 messageId 幂等', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'running' },
    }, 'acp-main');
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-2',
      state: { state: 'running' },
    }, 'sub-1');
    await waitFor(async () => ((await getSubagents(sessionId)).length === 2 ? true : null));

    // scope 优先于 sender
    emitUpdate(client, sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'sm-scope',
      senderSessionId: 'sub-1',
      recipientSessionId: 'sub-1',
      content: [{ type: 'text', text: 'scope' }],
    }, 'sub-2');
    // recipient → input
    emitUpdate(client, sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'sm-recipient',
      recipientSessionId: 'sub-1',
      senderSessionId: 'sub-2',
      content: [{ type: 'text', text: 'to child' }],
    });
    // sender → output
    emitUpdate(client, sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'sm-sender',
      senderSessionId: 'sub-2',
      content: [{ type: 'text', text: 'from child' }],
    });
    // 主会话流
    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-main',
      content: [{ type: 'text', text: 'main' }],
    });

    const sub2Messages = await waitFor(async () => {
      const rows = await getMessages(sessionId, 'sub-2');
      return rows.length >= 2 ? rows : null;
    });
    expect(sub2Messages.find((message) => message.messageId === 'sm-scope')).toMatchObject({
      subagentId: 'sub-2',
      subagentPath: ['sub-1', 'sub-2'],
    });
    expect(sub2Messages.find((message) => message.messageId === 'sm-sender')).toMatchObject({
      subagentId: 'sub-2',
      direction: 'output',
    });

    const sub1Messages = await waitFor(async () => {
      const rows = await getMessages(sessionId, 'sub-1');
      return rows.length >= 1 ? rows : null;
    });
    expect(sub1Messages.find((message) => message.messageId === 'sm-recipient')).toMatchObject({
      subagentId: 'sub-1',
      direction: 'input',
    });

    const mainMessages = await getMessages(sessionId);
    expect(mainMessages.map((message) => message.messageId)).toContain('m-main');
    expect(mainMessages.every((message) => message.subagentId === null)).toBe(true);

    // 幂等：重复回放不重复
    emitUpdate(client, sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'sm-sender',
      senderSessionId: 'sub-2',
      content: [{ type: 'text', text: 'from child (replay)' }],
    });
    await sleep(500);
    const afterReplay = await getMessages(sessionId, 'sub-2');
    expect(afterReplay.filter((message) => message.messageId === 'sm-sender')).toHaveLength(1);

    client.disconnect();
  });

  it('API-SAG5b: 子会话作用域 chunk 行粒度落库并带归属', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-chunk',
      state: { state: 'running' },
    }, 'acp-main');
    await waitFor(async () => ((await getSubagents(sessionId)).length === 1 ? true : null));

    for (const text of ['he', 'llo']) {
      emitUpdate(client, sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'chunk-1',
        content: { type: 'text', text },
      }, 'sub-chunk');
    }

    const chunks = await waitFor(async () => {
      const rows = await getMessages(sessionId, 'sub-chunk');
      return rows.length >= 2 ? rows : null;
    });
    expect(chunks).toHaveLength(2);
    expect(chunks.every((row) => row.messageId === 'chunk-1')).toBe(true);
    expect(chunks.every((row) => row.subagentId === 'sub-chunk')).toBe(true);
    expect(chunks.every((row) => Array.isArray(row.subagentPath))).toBe(true);
    expect(chunks[0].subagentPath).toEqual(['sub-chunk']);
    // 主会话流不混入子会话 chunk
    const main = await getMessages(sessionId);
    expect(main.some((row) => row.messageId === 'chunk-1')).toBe(false);

    client.disconnect();
  });

  it('API-SAG10: 交互归属（scope / toolCallId 锚点 / 无归属）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);
    // interactionId 全局唯一：加运行期后缀，保证套件可重复执行（旧记录不污染新会话）
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const scopeId = `perm-scope-1-${tag}`;
    const anchorId = `perm-anchor-1-${tag}`;
    const noneId = `perm-none-1-${tag}`;
    const mainScopeId = `perm-main-scope-1-${tag}`;

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'running' },
      _meta: { toolCallId: 'tc-anchor' },
    }, 'acp-main');
    await waitFor(async () => ((await getSubagents(sessionId)).length ? true : null));

    client.emit('acp:permission', {
      requestId: scopeId,
      sessionId,
      scopeSessionId: 'sub-1',
      toolCall: { toolCallId: 'tc-perm-1', title: 'Edit file' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    client.emit('acp:permission', {
      requestId: anchorId,
      sessionId,
      toolCall: { toolCallId: 'tc-anchor', title: 'Anchored' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    client.emit('acp:permission', {
      requestId: noneId,
      sessionId,
      toolCall: { toolCallId: 'tc-none', title: 'No owner' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    client.emit('acp:permission', {
      requestId: mainScopeId,
      sessionId,
      scopeSessionId: 'acp-main',
      toolCall: { toolCallId: 'tc-main-scope', title: 'Main session' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });

    const interactions = await waitFor(async () => {
      const rows = (await (
        await gqlRequest(GET_INTERACTIONS, { id: sessionId }, authToken)
      ).json()).data.sessionInteractions as Array<Record<string, unknown>>;
      return rows.length >= 4 ? rows : null;
    });
    const byId = new Map(interactions.map((row) => [row.interactionId, row]));
    expect(byId.get(scopeId)?.subagentId).toBe('sub-1');
    expect(byId.get(anchorId)?.subagentId).toBe('sub-1');
    expect(byId.get(noneId)?.subagentId).toBeNull();
    expect(byId.get(mainScopeId)?.subagentId).toBeNull();

    client.disconnect();
  });

  it('API-SAG10b: elicitation 交互归属（scope / toolCallId 锚点 / 无归属）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-e1',
      state: { state: 'running' },
      _meta: { toolCallId: 'tc-e1' },
    }, 'acp-main');
    await waitFor(async () => ((await getSubagents(sessionId)).length ? true : null));

    const schema = { type: 'object', properties: { strategy: { type: 'string' } } };
    // interactionId 全局唯一：运行期后缀保证可重复执行
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const scopeId = `elic-scope-1-${tag}`;
    const anchorId = `elic-anchor-1-${tag}`;
    const noneId = `elic-none-1-${tag}`;
    client.emit('acp:elicitation', {
      requestId: scopeId,
      sessionId,
      scopeSessionId: 'sub-e1',
      mode: 'form',
      message: 'scoped',
      requestedSchema: schema,
    });
    client.emit('acp:elicitation', {
      requestId: anchorId,
      sessionId,
      toolCallId: 'tc-e1',
      mode: 'form',
      message: 'anchored',
      requestedSchema: schema,
    });
    client.emit('acp:elicitation', {
      requestId: noneId,
      sessionId,
      mode: 'form',
      message: 'no owner',
      requestedSchema: schema,
    });

    const interactions = await waitFor(async () => {
      const rows = (await (
        await gqlRequest(GET_INTERACTIONS, { id: sessionId }, authToken)
      ).json()).data.sessionInteractions as Array<Record<string, unknown>>;
      return rows.length >= 3 ? rows : null;
    });
    const byId = new Map(interactions.map((row) => [row.interactionId, row]));
    expect(byId.get(scopeId)?.subagentId).toBe('sub-e1');
    expect(byId.get(anchorId)?.subagentId).toBe('sub-e1');
    expect(byId.get(noneId)?.subagentId).toBeNull();
    expect(byId.get(scopeId)?.kind).toBe('ELICITATION');

    client.disconnect();
  });

  it('API-SAG9: title/description/cwd 截断上限（200/2000/1024）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-long',
      title: 't'.repeat(300),
      description: 'd'.repeat(3000),
      cwd: '/'.concat('c'.repeat(2000)),
      state: { state: 'running' },
      _meta: { toolCallId: 'tc-long' },
    }, 'acp-main');

    const node = await waitFor(async () => (await getSubagents(sessionId))[0]);
    expect((node.title as string).length).toBe(200);
    expect((node.description as string).length).toBe(2000);
    expect(node).not.toHaveProperty('_meta');

    // cwd 不在 GraphQL SubagentNode 选择集；MONGODB_URI 存在时直连校验 1024 截断。
    if (process.env.MONGODB_URI) {
      const mongoose = (await import('mongoose')).default;
      const connection = mongoose.createConnection(process.env.MONGODB_URI, {
        tlsAllowInvalidCertificates: true,
      });
      try {
        await connection.asPromise();
        const doc = await connection.db!
          .collection('subagentnodes')
          .findOne({ subagentId: 'sub-long' });
        expect(String(doc?.cwd ?? '').length).toBe(1024);
        // 安全红线：`_meta` 仅约定键可读，绝不整体落库
        expect(doc).not.toBeNull();
        expect(Object.keys(doc ?? {})).not.toContain('_meta');
      } finally {
        await connection.close();
      }
    }

    client.disconnect();
  });

  it('API-SAG9b: 单会话 500 节点上限（第 501 个拒建，既有节点仍可 patch）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId);

    for (let i = 0; i < 500; i += 1) {
      emitUpdate(client, sessionId, {
        sessionUpdate: 'subagent_update',
        sessionId: `sub-${i}`,
        state: { state: i % 2 === 0 ? 'running' : 'idle' },
      }, 'acp-main');
    }

    const nodes = await waitFor(async () => {
      const rows = await getSubagents(sessionId);
      return rows.length >= 500 ? rows : null;
    }, 60000);
    expect(nodes).toHaveLength(500);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-overflow',
      title: 'overflow',
      state: { state: 'running' },
    }, 'acp-main');
    await sleep(1000);
    const afterOverflow = await getSubagents(sessionId);
    expect(afterOverflow).toHaveLength(500);
    expect(afterOverflow.some((node) => node.subagentId === 'sub-overflow')).toBe(false);

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-0',
      title: 'patched-existing',
    }, 'acp-main');
    const patched = await waitFor(async () => {
      const row = (await getSubagents(sessionId)).find((node) => node.subagentId === 'sub-0');
      return row?.title === 'patched-existing' ? row : null;
    });
    expect(patched.title).toBe('patched-existing');

    client.disconnect();
  }, 120000);

  it('API-SAG11: 能力 26 项含 subagents.native（含 prompt.midRunInject 预留位）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(client, controllerId, makeCapabilities());

    const session = (await (await gqlRequest(GET_SESSION, { id: sessionId }, authToken)).json())
      .data.session;
    expect(session.features).toHaveLength(FEATURE_IDS.length);
    expect(FEATURE_IDS).toHaveLength(26);
    expect(session.features.map((feature: { id: string }) => feature.id)).toEqual(FEATURE_IDS);
    expect(
      session.features.find((feature: { id: string }) => feature.id === 'subagents.native')?.status,
    ).toBe('supported');
    // raw 原文透出：clientCapabilities 的 subagents 客户端能力声明
    expect(session.agentCapabilities.raw.clientCapabilities).toMatchObject({ subagents: {} });

    client.disconnect();
  });

  it('API-SAG11b: controller 上报 subagents.native unsupported 时 GraphQL 原样透出（v1 未声明归一化）', async () => {
    const { controllerId, client } = await createController();
    const sessionId = await createSession(
      client,
      controllerId,
      makeCapabilities({ 'subagents.native': 'unsupported' }),
    );

    const session = (await (await gqlRequest(GET_SESSION, { id: sessionId }, authToken)).json())
      .data.session;
    const feature = session.features.find(
      (item: { id: string }) => item.id === 'subagents.native',
    );
    // v1 未声明在 agent-controller 侧归一为 unsupported（T-SAGC1 单测覆盖），API 层不得改写状态
    expect(feature).toMatchObject({ status: 'unsupported', detail: '未声明 subagents.native' });
    expect(session.features).toHaveLength(FEATURE_IDS.length);

    client.disconnect();
  });
});
