import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser, uniqueFrontUsername } from '../support/front-users.js';

/**
 * T-API-PARTS1~3（sendSessionMessage parts 全链）与 T-API-FC1~3（sessionFileContent 契约）。
 */

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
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

const SEND_MESSAGE = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!, $type: AcpMessageType, $parts: [PromptPartInput!]) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: $type, parts: $parts) {
      id content metadata
    }
  }
`;

const SESSION_MESSAGES = `
  query SessionMessages($sessionId: ID!) {
    sessionMessages(sessionId: $sessionId) { id content metadata }
  }
`;

const FILE_CONTENT = `
  query SessionFileContent($sessionId: ID!, $path: String!) {
    sessionFileContent(sessionId: $sessionId, path: $path) { path content truncated sizeBytes }
  }
`;

describe('Session content preview API (T-API-PARTS1~3, T-API-FC1~3)', () => {
  let token = '';
  let sessionId = '';
  let controllerClient: ClientSocket | null = null;

  beforeAll(async () => {
    token = (await createFrontUser(`parts-${Date.now()}`)).token;
    const keyRes = await gqlRequest(CREATE_KEY, { input: { name: `parts-key-${Date.now()}`, type: 'local' } }, token);
    const keyJson = await keyRes.json();
    const rawKey = keyJson.data.createControllerKey.rawKey as string;
    let controllerId = keyJson.data.createControllerKey.key.id as string;

    // createWorkspace/createSession 要求控制器已注册为 online：通过 controller-api 注册 fake 控制器。
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: rawKey, hostname: 'parts-host', version: '2.0.0' });
    const reg = await registered;
    // createControllerKey 返回 key id；register 返回绑定后的 controller id，后续一律用后者。
    controllerId = reg.controllerId;
    // 会话创建会下发 acp:start；回执成功即可，不依赖真实 ACP 进程。
    client.on('acp:start', (payload: { requestId: string; sessionId: string }) => {
      client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: `ext_parts_${Date.now()}`,
      });
    });
    controllerClient = client;

    const wsRes = await gqlRequest(
      CREATE_WORKSPACE,
      { input: { controllerId, path: `/tmp/parts-ws-${Date.now()}` } },
      token,
    );
    const wsJson = await wsRes.json();
    expect(wsJson.errors, JSON.stringify(wsJson.errors)).toBeUndefined();
    const sessionRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId, workspaceId: wsJson.data.createWorkspace.id, acpServerType: 'opencode', mcpServerIds: [] } },
      token,
    );
    const sessionJson = await sessionRes.json();
    sessionId = sessionJson.data.createSession.session.id;
  }, 60000);

  afterAll(() => {
    controllerClient?.disconnect();
    controllerClient = null;
  });

  it('T-API-PARTS1 parts 过滤：trim 空文本被滤；全空拒绝 empty prompt', async () => {
    const emptyRes = await gqlRequest(
      SEND_MESSAGE,
      { sessionId, content: '', type: 'text', parts: [{ type: 'text', text: '   ' }] },
      token,
    );
    const emptyJson = await emptyRes.json();
    expect(emptyJson.errors?.[0]?.message).toContain('empty prompt');

    const okRes = await gqlRequest(
      SEND_MESSAGE,
      {
        sessionId,
        content: '',
        type: 'text',
        parts: [
          { type: 'text', text: '  a  ' },
          { type: 'text', text: '' },
          { type: 'text', text: 'b' },
        ],
      },
      token,
    );
    const okJson = await okRes.json();
    expect(okJson.errors).toBeUndefined();
  });

  it('T-API-PARTS2 持久化：content=合并文本(\\n\\n)；metadata.parts 全量含图片', async () => {
    const res = await gqlRequest(
      SEND_MESSAGE,
      {
        sessionId,
        content: 'ignored',
        type: 'text',
        parts: [
          { type: 'text', text: 'hello' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png', name: 'shot.png' },
          { type: 'text', text: 'world' },
        ],
      },
      token,
    );
    const json = await res.json();
    expect(json.errors).toBeUndefined();
    const message = json.data.sendSessionMessage;
    expect(message.content).toEqual({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'hello\n\nworld' },
    });
    const metadata = JSON.parse(message.metadata);
    expect(metadata.parts).toHaveLength(3);
    expect(metadata.parts[1]).toMatchObject({ type: 'image', mimeType: 'image/png', name: 'shot.png' });
  });

  it('T-API-PARTS3 历史可回看：sessionMessages 携带 metadata.parts', async () => {
    const res = await gqlRequest(SESSION_MESSAGES, { sessionId }, token);
    const json = await res.json();
    const messages = json.data.sessionMessages as Array<Record<string, any>>;
    const withParts = messages.find((message) => message.metadata && JSON.parse(message.metadata).parts);
    expect(withParts).toBeTruthy();
    expect(JSON.parse(withParts!.metadata).parts.length).toBeGreaterThan(0);
  });

  it('T-API-FC1 sessionFileContent 越界路径 400（BAD_USER_INPUT）', async () => {
    const res = await gqlRequest(FILE_CONTENT, { sessionId, path: '../../etc/passwd' }, token);
    const json = await res.json();
    expect(json.errors?.[0]?.message).toBeTruthy();
  });

  it('T-API-FC2 非归属会话 Session not found', async () => {
    const otherToken = (await createFrontUser(uniqueFrontUsername('po'))).token;
    const res = await gqlRequest(FILE_CONTENT, { sessionId, path: 'src/a.ts' }, otherToken);
    const json = await res.json();
    expect(json.errors?.[0]?.message).toContain('Session not found');
  });

  it('T-API-FC3 控制器离线/文件读取超时统一文案', async () => {
    // fake 控制器在线但不响应 fs 读请求：轮询超时后返回与离线相同的统一文案
    const res = await gqlRequest(FILE_CONTENT, { sessionId, path: 'src/a.ts' }, token);
    const json = await res.json();
    expect(json.errors?.[0]?.message).toBe('Controller offline or file read timeout');
  }, 30000);
});
