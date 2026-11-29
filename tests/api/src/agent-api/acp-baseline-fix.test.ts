import { describe, it, expect, beforeAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const SSE_BASE_URL = (process.env.API_URL || 'http://localhost:10001').replace(/\/graphql\/?$/, '');
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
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
    createSession(input: $input) { session { id status title } }
  }
`;
const SEND_SESSION_MESSAGE = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!, $type: AcpMessageType, $parts: [PromptPartInput!], $attachments: [MessageAttachmentInput!]) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: $type, parts: $parts, attachments: $attachments) {
      id metadata
    }
  }
`;
const SET_CONFIG_OPTION = `
  mutation SetSessionConfigOption($sessionId: ID!, $configId: String!, $value: String!) {
    setSessionConfigOption(sessionId: $sessionId, configId: $configId, value: $value)
  }
`;
const GET_SESSION = `
  query GetSession($id: ID!) {
    session(id: $id) { id title configOptions { id type currentValue } }
  }
`;
const GET_MESSAGES = `
  query GetMessages($sessionId: ID!) {
    sessionMessages(sessionId: $sessionId, limit: 50) { id content metadata }
  }
`;

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

async function createFreshController(): Promise<{ controllerId: string; client: ClientSocket }> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `acpb-${Date.now()}`, type: 'local' } },
    authToken,
  );
  const keyBody = await keyRes.json();
  const rawKey = keyBody.data.createControllerKey.rawKey;

  const client = createClient();
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', { key: rawKey, hostname: 'acpb-test-host', version: '2.0.0' });
  const regData = await registered;
  return { controllerId: regData.controllerId, client };
}

async function createWorkspace(controllerId: string): Promise<string> {
  const res = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/acpb-test-${Date.now()}` } },
    authToken,
  );
  const body = await res.json();
  return body.data.createWorkspace.id;
}

interface SessionSetup {
  sessionId: string;
  controllerId: string;
  client: ClientSocket;
  workspaceId: string;
  startPayload?: Record<string, unknown>;
}

/**
 * 创建会话并让 fake controller 完成 acp:start。
 * inputExtra 透传到 CreateSessionInput；startExtra 合并进 acp:start:result。
 */
async function createSession(
  inputExtra: Record<string, unknown> = {},
  startExtra: Record<string, unknown> = {},
): Promise<SessionSetup> {
  const { controllerId, client } = await createFreshController();
  const workspaceId = await createWorkspace(controllerId);

  let sessionId = '';
  let resolveSessionId!: (id: string) => void;
  const sessionIdReady = new Promise<string>((resolve) => { resolveSessionId = resolve; });

  let startPayload: Record<string, unknown> | undefined;
  client.once('acp:start', async (data: Record<string, unknown>) => {
    startPayload = data;
    const sid = await sessionIdReady;
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: sid,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
      ...startExtra,
    });
  });

  const res = await gqlRequest(
    CREATE_SESSION,
    {
      input: {
        controllerId,
        acpServerType: 'opencode',
        workspaceId,
        ...inputExtra,
      },
    },
    authToken,
  );
  const body = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  sessionId = body.data.createSession.session.id;
  resolveSessionId(sessionId);
  await sleep(500);

  return { sessionId, controllerId, client, workspaceId, startPayload };
}

/** 打开会话 SSE 并返回按 predicate 读取事件的函数。 */
async function openSse(sessionId: string): Promise<{
  controller: AbortController;
  readUntil: (predicate: (event: any) => boolean, timeoutMs?: number) => Promise<any>;
}> {
  const controller = new AbortController();
  const res = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
    headers: { Authorization: `Bearer ${authToken}`, 'Accept-Encoding': 'identity' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const readUntil = async (predicate: (event: any) => boolean, timeoutMs = 10000): Promise<any> => {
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

let authToken = '';

describe('ACP v1 基线修复 API（API-ACPB1~6）', () => {
  beforeAll(async () => {
    const frontUser = await createFrontUser();
    authToken = frontUser.token;
    expect(authToken).toBeTruthy();
  });

  it('API-ACPB1 set-config-option 失败回执 → SSE session_error 含 configId', async () => {
    const { sessionId, client } = await createSession({}, {
      configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'false' }],
    });
    client.once('acp:set-config-option', (data: { sessionId: string; configId: string }) => {
      client.emit('acp:set-config-option:result', {
        sessionId: data.sessionId,
        configId: data.configId,
        success: false,
        error: 'boolean option rejected',
      });
    });

    const sse = await openSse(sessionId);
    await sleep(300);
    const mutation = await gqlRequest(
      SET_CONFIG_OPTION,
      { sessionId, configId: 'flag', value: 'true' },
      authToken,
    );
    const mutationBody = await mutation.json();
    expect(mutationBody.data.setSessionConfigOption).toBe(true);

    const event = await sse.readUntil((evt) => evt.type === 'session_error');
    expect(event).toBeTruthy();
    expect(event.data.configId).toBe('flag');
    expect(event.data.error).toBe('boolean option rejected');

    sse.controller.abort();
    client.disconnect();
  }, 30000);

  it('API-ACPB2 set-config-option 成功 → configOptions 快照经 SSE status 下发', async () => {
    const { sessionId, client } = await createSession({}, {
      configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'false' }],
    });
    client.once('acp:set-config-option', (data: { sessionId: string; configId: string }) => {
      client.emit('acp:config-options', {
        sessionId: data.sessionId,
        configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'true' }],
      });
      client.emit('acp:set-config-option:result', {
        sessionId: data.sessionId,
        configId: data.configId,
        success: true,
      });
    });

    const sse = await openSse(sessionId);
    await sleep(300);
    await gqlRequest(SET_CONFIG_OPTION, { sessionId, configId: 'flag', value: 'true' }, authToken);

    const event = await sse.readUntil(
      (evt) => evt.type === 'status' && Array.isArray(evt.data?.configOptions)
        && evt.data.configOptions.some((opt: any) => opt.id === 'flag' && opt.currentValue === 'true'),
    );
    expect(event).toBeTruthy();

    const sessionRes = await gqlRequest(GET_SESSION, { id: sessionId }, authToken);
    const sessionBody = await sessionRes.json();
    expect(sessionBody.data.session.configOptions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'flag', currentValue: 'true' })]),
    );

    sse.controller.abort();
    client.disconnect();
  }, 30000);

  it('API-ACPB3 session_info_update → SSE title:changed 且不落消息', async () => {
    const { sessionId, client } = await createSession();
    const sse = await openSse(sessionId);
    await sleep(300);

    client.emit('acp:message', {
      sessionId,
      message: { sessionUpdate: 'session_info_update', title: '实时标题-ACPB' },
    });

    const event = await sse.readUntil((evt) => evt.type === 'title:changed');
    expect(event).toBeTruthy();
    expect(event.data.title).toBe('实时标题-ACPB');

    const sessionRes = await gqlRequest(GET_SESSION, { id: sessionId }, authToken);
    const sessionBody = await sessionRes.json();
    expect(sessionBody.data.session.title).toBe('实时标题-ACPB');

    const messagesRes = await gqlRequest(GET_MESSAGES, { sessionId }, authToken);
    const messagesBody = await messagesRes.json();
    const updates = (messagesBody.data.sessionMessages as Array<{ content: unknown }>)
      .map((msg) => (typeof msg.content === 'string' ? JSON.parse(msg.content) : msg.content))
      .filter((content: any) => content?.sessionUpdate === 'session_info_update');
    expect(updates).toHaveLength(0);

    sse.controller.abort();
    client.disconnect();
  }, 30000);

  it('API-ACPB4 attachments（audio/resource/resource_link）全链路到达 controller', async () => {
    const { sessionId, client } = await createSession();
    const messageEvent = waitForEvent<{ message: { parts?: Array<{ type: string }> } }>(client, 'acp:message');

    const res = await gqlRequest(SEND_SESSION_MESSAGE, {
      sessionId,
      content: 'hello',
      type: 'text',
      parts: [{ type: 'text', text: 'hello' }, { type: 'image', data: 'IMG', mimeType: 'image/png' }],
      attachments: [
        { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
        { type: 'resource', uri: 'file:///tmp/a.txt', text: 'body', mimeType: 'text/plain' },
        { type: 'resource_link', uri: 'https://example.com/b.txt', name: 'b.txt', size: 12 },
      ],
    }, authToken);
    const body = await res.json();
    expect(body.errors).toBeUndefined();
    expect(body.data.sendSessionMessage.id).toBeTruthy();

    const payload = await messageEvent;
    expect(payload.message.parts?.map((part) => part.type)).toEqual([
      'text', 'image', 'audio', 'resource', 'resource_link',
    ]);

    const messagesRes = await gqlRequest(GET_MESSAGES, { sessionId }, authToken);
    const messagesBody = await messagesRes.json();
    const inputMessage = (messagesBody.data.sessionMessages as Array<{ metadata: string | null; content: unknown }>)
      .find((msg) => {
        const content = typeof msg.content === 'string' ? JSON.parse(msg.content) : msg.content;
        return content?.sessionUpdate === 'user_message_chunk';
      });
    const metadata = JSON.parse(inputMessage!.metadata as string) as { parts: Array<{ type: string }> };
    expect(metadata.parts.map((part) => part.type)).toEqual([
      'text', 'image', 'audio', 'resource', 'resource_link',
    ]);

    client.disconnect();
  }, 30000);

  it('API-ACPB5 createSession.additionalDirectories 到达 acp:start 载荷', async () => {
    const setup = await createSession({ additionalDirectories: ['/tmp/acpb-extra-a', '/tmp/acpb-extra-b'] });
    expect(setup.startPayload?.additionalDirectories).toEqual([
      '/tmp/acpb-extra-a',
      '/tmp/acpb-extra-b',
    ]);
    setup.client.disconnect();
  }, 30000);

  it('API-ACPB6 listHistorySessions cursor 分页不重不漏、末页 nextCursor=null', async () => {
    const { controllerId, client } = await createFreshController();
    const workspaceId = await createWorkspace(controllerId);

    client.on('acp:list-sessions', (payload: { requestId: string; cwd: string; cursor?: string }) => {
      const isSecond = payload.cursor === 'page-2';
      client.emit('acp:list-sessions:result', {
        requestId: payload.requestId,
        success: true,
        sessions: isSecond
          ? [{ sessionId: 'acpb_hist_3', title: 'H3', cwd: payload.cwd, updatedAt: null }]
          : [
            { sessionId: 'acpb_hist_1', title: 'H1', cwd: payload.cwd, updatedAt: null },
            { sessionId: 'acpb_hist_2', title: 'H2', cwd: payload.cwd, updatedAt: null },
          ],
        ...(isSecond ? {} : { nextCursor: 'page-2' }),
      });
    });

    const LIST = `
      query ListHistorySessions($controllerId: ID!, $workspaceId: ID!, $cursor: String) {
        listHistorySessions(controllerId: $controllerId, workspaceId: $workspaceId, cursor: $cursor) {
          sessions { sessionId }
          nextCursor
        }
      }
    `;

    const firstRes = await gqlRequest(LIST, { controllerId, workspaceId }, authToken);
    const firstBody = await firstRes.json();
    expect(firstBody.errors).toBeUndefined();
    const firstPage = firstBody.data.listHistorySessions;
    expect(firstPage.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['acpb_hist_1', 'acpb_hist_2']);
    expect(firstPage.nextCursor).toBe('page-2');

    const secondRes = await gqlRequest(LIST, { controllerId, workspaceId, cursor: 'page-2' }, authToken);
    const secondBody = await secondRes.json();
    const secondPage = secondBody.data.listHistorySessions;
    expect(secondPage.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['acpb_hist_3']);
    expect(secondPage.nextCursor).toBeNull();

    client.disconnect();
  }, 30000);
});
