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
const GET_MESSAGES_PAGE = `
  query GetMessagesPage($id: ID!, $before: ID, $limit: Int, $subagentId: String) {
    sessionMessages(sessionId: $id, before: $before, limit: $limit, subagentId: $subagentId) {
      id messageId direction type subagentId subagentPath
    }
  }
`;
const GET_INTERACTIONS = `
  query GetInteractions($id: ID!) {
    sessionInteractions(sessionId: $id) { interactionId kind status subagentId }
  }
`;

let authToken = '';

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('timeout waiting for condition');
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

  it('API-SAG6b: 子会话树按 path 升序（含嵌套）且只读会话仍可读取', async () => {
    const { client, sessionId } = await createControllerAndSession();

    // 乱序上行：先根 sub-2，再根 sub-1，最后嵌套 sub-1a（scope=sub-1）
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-2',
      state: { state: 'running' },
    }, 'acp-main');
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1',
      state: { state: 'running' },
    }, 'acp-main');
    emitUpdate(client, sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'sub-1a',
      state: { state: 'running' },
    }, 'sub-1');

    const nodes = await waitUntil(async () => {
      const rows = await getSubagents(sessionId);
      return rows.length === 3 ? rows : null;
    });
    expect(nodes.map((node) => node.path)).toEqual([['sub-1'], ['sub-1', 'sub-1a'], ['sub-2']]);
    expect(nodes.find((node) => node.subagentId === 'sub-1a')).toMatchObject({
      parentSubagentId: 'sub-1',
    });

    // 只读（ended）会话：树仍可读取，字段与结束前一致
    client.emit('acp:stopped', { sessionId, reason: 'test-ended' });
    await sleep(500);
    const afterEnded = await getSubagents(sessionId);
    expect(afterEnded).toHaveLength(3);
    expect(afterEnded.map((node) => node.subagentId)).toContain('sub-1a');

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

  it('API-SAG7b: 游标 clamp（limit 1..100）、超长 subagentId 与多租户/未鉴权错误码', async () => {
    const { client, sessionId } = await createControllerAndSession();

    for (const messageId of ['m-1', 'm-2', 'm-3']) {
      emitUpdate(client, sessionId, {
        sessionUpdate: 'agent_message',
        messageId,
        content: [{ type: 'text', text: messageId }],
      });
    }
    await waitUntil(async () => {
      const rows = (await (
        await gqlRequest(GET_MESSAGES_PAGE, { id: sessionId }, authToken)
      ).json()).data.sessionMessages;
      return rows.length === 3 ? rows : null;
    });

    const page = async (variables: Record<string, unknown>) =>
      (await (await gqlRequest(GET_MESSAGES_PAGE, { id: sessionId, ...variables }, authToken)).json())
        .data.sessionMessages as Array<Record<string, unknown>>;

    // limit 缺省 25（此处 3 条全量返回，升序）
    expect((await page({})).map((message) => message.messageId)).toEqual(['m-1', 'm-2', 'm-3']);
    // limit 2 → 仅最后两条（升序）
    expect((await page({ limit: 2 })).map((message) => message.messageId)).toEqual(['m-2', 'm-3']);
    // limit 0 → clamp 到 1
    expect((await page({ limit: 0 })).map((message) => message.messageId)).toEqual(['m-3']);
    // limit 1000 → clamp 到 100（不报错，返回全部 3 条）
    expect((await page({ limit: 1000 })).map((message) => message.messageId)).toEqual([
      'm-1',
      'm-2',
      'm-3',
    ]);
    // before 游标：仅返回更早的消息
    const all = await page({});
    const cursor = all[all.length - 1].id as string;
    expect((await page({ before: cursor })).map((message) => message.messageId)).toEqual([
      'm-1',
      'm-2',
    ]);

    // subagentId 超长（>200）→ BAD_USER_INPUT
    const tooLong = await (
      await gqlRequest(GET_MESSAGES, { id: sessionId, subagentId: 's'.repeat(201) }, authToken)
    ).json();
    expect(tooLong.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    // 多租户隔离：他人会话统一 `Session not found`（不泄露存在性）
    const other: FrontUser = await createFrontUser();
    const otherMessages = await (
      await gqlRequest(GET_MESSAGES_PAGE, { id: sessionId }, other.token)
    ).json();
    expect(otherMessages.errors?.[0]?.message).toBe('Session not found');
    const otherSubagents = await (
      await gqlRequest(GET_SUBAGENTS, { id: sessionId }, other.token)
    ).json();
    expect(otherSubagents.errors?.[0]?.message).toBe('Session not found');
    const otherInteractions = await (
      await gqlRequest(GET_INTERACTIONS, { id: sessionId }, other.token)
    ).json();
    expect(otherInteractions.errors?.[0]?.message).toBe('Session not found');

    // 未鉴权 → Not authenticated
    const anonymous = await (await gqlRequest(GET_MESSAGES_PAGE, { id: sessionId })).json();
    expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');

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

    // 刷新重连：新连接初态树/消息与断线前一致、`subagents` 只发一次（无重复）
    const reconnected = await new Promise<{ status: number; text: string }>(async (resolve, reject) => {
      const reconnect = new AbortController();
      const timer = setTimeout(() => reconnect.abort(), 10000);
      try {
        const res2 = await fetch(
          `${SSE_BASE_URL}/api/session/${sessionId}/stream?token=${encodeURIComponent(authToken)}`,
          { signal: reconnect.signal, headers: { Accept: 'text/event-stream' } },
        );
        clearTimeout(timer);
        const reader2 = res2.body!.getReader();
        const text = await readUntil(reader2, (chunk) => chunk.includes('"type":"subagents"'));
        reader2.cancel();
        reconnect.abort();
        resolve({ status: res2.status, text });
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
    expect(reconnected.status).toBe(200);
    expect(reconnected.text.match(/"type":"subagents"/g)).toHaveLength(1);
    expect(reconnected.text).toContain('"subagentId":"sub-1"');
    expect(reconnected.text).toContain('"stopReason":"end_turn"');
    // history 仅回放主会话流；子会话消息经 GraphQL sessionMessages(subagentId) 兜底
    expect(reconnected.text).toContain('m-main-sse');
    expect(reconnected.text).not.toContain('m-child-sse');

    client.disconnect();
  });

  it('API-SAG8b: 无子会话时初态恒发空 `subagents` 数组', async () => {
    const { client, sessionId } = await createControllerAndSession();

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
    expect(initial).toContain('"type":"subagents"');
    expect(initial).toContain('"data":[]');

    reader.cancel();
    controller.abort();
    client.disconnect();
  });
});
