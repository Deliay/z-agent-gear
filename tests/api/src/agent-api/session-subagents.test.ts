import { describe, it, expect, beforeAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const SSE_BASE_URL = (process.env.API_URL || 'http://localhost:10001').replace(/\/graphql\/?$/, '');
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
      id subagentId parentSubagentId path title state stopReason cancelSupported startedAt endedAt updatedAt
    }
  }
`;
const GET_MESSAGES = `
  query GetMessages($id: ID!, $subagentId: String) {
    sessionMessages(sessionId: $id, subagentId: $subagentId) {
      id messageId direction type subagentId subagentPath
    }
  }
`;

let authToken = '';

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function createControllerAndSession(): Promise<{
  controllerId: string;
  client: ClientSocket;
  sessionId: string;
}> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `sag-query-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    authToken,
  );
  const rawKey = (await keyRes.json()).data.createControllerKey.rawKey;
  const client = createClient();
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', { key: rawKey, hostname: 'sag-query', version: '2.0.0' });
  const { controllerId } = await registered;

  const wsRes = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/sag-query-${Date.now()}` } },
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
  });
  await sleep(400);
  return { controllerId, client, sessionId };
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

async function getSubagents(sessionId: string, token = authToken): Promise<Array<Record<string, unknown>>> {
  return (await (await gqlRequest(GET_SUBAGENTS, { id: sessionId }, token)).json())
    .data.sessionSubagents;
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 10000,
): Promise<string> {
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += new TextDecoder().decode(value);
    if (predicate(buffer)) return buffer;
  }
  return buffer;
}

describe('agent-api 子会话树查询与 SSE（API-SAG）', () => {
  beforeAll(async () => {
    const frontUser = await createFrontUser();
    authToken = frontUser.token;
    expect(authToken).toBeTruthy();
  });

  it('API-SAG6: 无子会话返回空列表；他人会话报 Session not found', async () => {
    const { client, sessionId } = await createControllerAndSession();
    expect(await getSubagents(sessionId)).toEqual([]);

    const other: FrontUser = await createFrontUser();
    const res = await gqlRequest(GET_SUBAGENTS, { id: sessionId }, other.token);
    const body = await res.json();
    expect(body.errors?.[0]?.message).toBe('Session not found');

    // 只读（ended）会话仍允许读取子会话树
    client.emit('acp:stopped', { sessionId, reason: 'test-ended' });
    await sleep(500);
    expect(await getSubagents(sessionId)).toEqual([]);

    client.disconnect();
  });

  it('API-SAG7: subagentId 过滤缺省主会话流 / 未知 id 空列表 / 非法格式 BAD_USER_INPUT', async () => {
    const { client, sessionId } = await createControllerAndSession();

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'running' },
    }, 'acp-main');
    await sleep(200);
    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-child',
      content: [{ type: 'text', text: 'child' }],
    }, 'sub-1');
    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-main',
      content: [{ type: 'text', text: 'main' }],
    });
    await sleep(500);

    const main = (await (await gqlRequest(GET_MESSAGES, { id: sessionId }, authToken)).json())
      .data.sessionMessages;
    expect(main.map((message: Record<string, unknown>) => message.messageId)).toContain('m-main');
    expect(main.some((message: Record<string, unknown>) => message.messageId === 'm-child')).toBe(false);

    const child = (await (
      await gqlRequest(GET_MESSAGES, { id: sessionId, subagentId: 'sub-1' }, authToken)
    ).json()).data.sessionMessages;
    expect(child.map((message: Record<string, unknown>) => message.messageId)).toContain('m-child');
    expect(child[0]).toMatchObject({ subagentId: 'sub-1', subagentPath: ['sub-1'] });

    const unknown = (await (
      await gqlRequest(GET_MESSAGES, { id: sessionId, subagentId: 'unknown' }, authToken)
    ).json()).data.sessionMessages;
    expect(unknown).toEqual([]);

    const invalid = await (
      await gqlRequest(GET_MESSAGES, { id: sessionId, subagentId: '   ' }, authToken)
    ).json();
    expect(invalid.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    client.disconnect();
  });

  it('API-SAG8: SSE 初态顺序 history → status → subagents，运行期 subagent 增量', async () => {
    const { client, sessionId } = await createControllerAndSession();

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      title: 'SSE child',
      state: { state: 'running' },
    }, 'acp-main');
    await sleep(300);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(
      `${SSE_BASE_URL}/api/session/${sessionId}/stream?token=${encodeURIComponent(authToken)}`,
      { signal: controller.signal, headers: { Accept: 'text/event-stream' } },
    );
    clearTimeout(timeout);
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const initial = await readUntil(reader, (text) => text.includes('"type":"subagents"'));
    const historyIndex = initial.indexOf('"type":"history"');
    const statusIndex = initial.indexOf('"type":"status"');
    const subagentsIndex = initial.indexOf('"type":"subagents"');
    expect(historyIndex).toBeGreaterThanOrEqual(0);
    expect(statusIndex).toBeGreaterThan(historyIndex);
    expect(subagentsIndex).toBeGreaterThan(statusIndex);
    expect(initial).toContain('"subagentId":"sub-1"');

    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-main-sse',
      content: [{ type: 'text', text: 'main' }],
    }, 'acp-main');
    emitUpdate(client, sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'm-child-sse',
      content: [{ type: 'text', text: 'child' }],
    }, 'sub-1');
    const messages = await readUntil(
      reader,
      (text) => text.includes('m-main-sse') && text.includes('m-child-sse'),
    );
    expect(messages).toContain('"subagentId":null');
    expect(messages).toContain('"subagentId":"sub-1"');
    expect(messages).toContain('"subagentPath":["sub-1"]');

    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'idle', stopReason: 'end_turn' },
    }, 'acp-main');
    const incremental = await readUntil(reader, (text) => text.includes('"type":"subagent"'));
    expect(incremental).toContain('"type":"subagent"');
    expect(incremental).toContain('"stopReason":"end_turn"');

    reader.cancel();
    controller.abort();
    client.disconnect();
  });
});
