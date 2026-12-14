import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const SSE_BASE_URL = (process.env.API_URL || 'http://localhost:10001').replace(/\/graphql\/?$/, '');

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const body: Record<string, unknown> = { query };
  if (variables) {
    body.variables = variables;
  }
  return fetch(AGENT_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) {
      key { id name }
      rawKey
    }
  }
`;

const SESSIONS_QUERY = `
  query Sessions {
    sessions {
      id userId controllerId controllerName acpServerType status
      externalSessionId cwd createdAt updatedAt endedAt
    }
  }
`;

const SESSION_QUERY = `
  query Session($id: ID!) {
    session(id: $id) {
      id userId controllerId controllerName acpServerType status
      externalSessionId cwd createdAt updatedAt endedAt
    }
  }
`;

const SESSION_MESSAGES_QUERY = `
  query SessionMessages($sessionId: ID!, $before: ID, $limit: Int) {
    sessionMessages(sessionId: $sessionId, before: $before, limit: $limit) {
      id sessionId direction type content metadata createdAt
    }
  }
`;

const ACP_CAPABILITIES_QUERY = `
  query AcpCapabilities($controllerId: ID!) {
    acpCapabilities(controllerId: $controllerId) {
      type available version checkedAt
    }
  }
`;

const REFRESH_ACP_CAPABILITIES_MUTATION = `
  mutation RefreshAcpCapabilities($controllerId: ID!) {
    refreshAcpCapabilities(controllerId: $controllerId) {
      type available version checkedAt
    }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) {
      session {
        id userId controllerId controllerName acpServerType status
        externalSessionId cwd createdAt updatedAt endedAt
      }
    }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) {
      id controllerId path
    }
  }
`;

const CLOSE_SESSION = `
  mutation CloseSession($id: ID!) {
    closeSession(id: $id)
  }
`;

const CLEAR_WORKSPACES = `
  mutation ClearWorkspaces($controllerId: ID!) {
    clearWorkspaces(controllerId: $controllerId)
  }
`;

const RESUME_SESSION = `
  mutation ResumeSession($id: ID!) {
    resumeSession(id: $id) {
      success
      status
      error
    }
  }
`;

const DELETE_SESSION = `
  mutation DeleteSession($id: ID!) {
    deleteSession(id: $id)
  }
`;

const SESSION_WITH_MODES_QUERY = `
  query Session($id: ID!) {
    session(id: $id) {
      id userId controllerId controllerName acpServerType status
      externalSessionId cwd createdAt updatedAt endedAt
      modes { id name description }
      currentModeId
      currentModel { id name provider }
      availableModels { id name provider }
      currentModelId
    }
  }
`;

const SET_SESSION_MODE = `
  mutation SetSessionMode($sessionId: ID!, $modeId: String!) {
    setSessionMode(sessionId: $sessionId, modeId: $modeId)
  }
`;

const SEND_SESSION_MESSAGE = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!, $type: AcpMessageType) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: $type) {
      id sessionId direction type content metadata createdAt
    }
  }
`;

const SET_SESSION_CONFIG_OPTION = `
  mutation SetSessionConfigOption($sessionId: ID!, $configId: String!, $value: String!) {
    setSessionConfigOption(sessionId: $sessionId, configId: $configId, value: $value)
  }
`;

const DELETE_HISTORY_SESSION = `
  mutation DeleteHistorySession($sessionId: ID!, $syncAgent: Boolean) {
    deleteHistorySession(sessionId: $sessionId, syncAgent: $syncAgent) {
      success
      syncedToAgent
      error
    }
  }
`;

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

let authToken = '';
let rawKey = '';
let controllerId = '';

async function newUserToken(): Promise<string> {
  const { token } = await createFrontUser();
  return token;
}

async function createKeyAndRegisterController(token: string): Promise<{ rawKey: string; controllerId: string }> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `sess-key-${Date.now()}`, type: 'local' } },
    token,
  );
  const keyBody = await keyRes.json();
  const key = keyBody.data.createControllerKey.rawKey;

  const client = createClient();
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', { key, hostname: 'sess-test-host', version: '2.0.0' });
  const regData = await registered;
  client.disconnect();

  return { rawKey: key, controllerId: regData.controllerId };
}

async function createWorkspace(ctrlId: string): Promise<string> {
  const path = `/tmp/sess-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId: ctrlId, path } },
    authToken,
  );
  const body = await res.json();
  if (body.errors) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(body.errors)} (controllerId=${ctrlId}, path=${path})`);
  }
  return body.data.createWorkspace.id;
}

async function clearWorkspaces(ctrlId: string): Promise<void> {
  await gqlRequest(CLEAR_WORKSPACES, { controllerId: ctrlId }, authToken);
}

describe('Session GraphQL API', () => {
  beforeAll(async () => {
    authToken = await newUserToken();
    expect(authToken).toBeTruthy();

    const ctrl = await createKeyAndRegisterController(authToken);
    rawKey = ctrl.rawKey;
    controllerId = ctrl.controllerId;

    // Clean up any workspaces from previous test runs to avoid hitting MAX_WORKSPACES limit
    await clearWorkspaces(controllerId);
  });

  describe('queries without auth', () => {
    it('should reject sessions query without token', async () => {
      const res = await gqlRequest(SESSIONS_QUERY);
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should reject session query without token', async () => {
      const res = await gqlRequest(SESSION_QUERY, { id: '000000000000000000000000' });
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should reject createSession without auth', async () => {
      const wsId = '000000000000000000000000';
      const res = await gqlRequest(CREATE_SESSION, {
        input: { controllerId, acpServerType: 'opencode', workspaceId: wsId },
      });
      const body = await res.json();
      expect(body.errors).toBeDefined();
    });
  });

  describe('createSession', () => {
    it('should create a new session', async () => {
      const wsId = await createWorkspace(controllerId);
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.createSession.session.id).toBeDefined();
      expect(body.data.createSession.session.status).toBe('creating');
      expect(body.data.createSession.session.controllerName).toBe('sess-test-host');
      expect(body.data.createSession.session.cwd).toBeDefined();
    });

    it('should reject createSession with invalid controllerId', async () => {
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: '000000000000000000000000', acpServerType: 'opencode', workspaceId: '000000000000000000000000' } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Controller not found');
    });

    it('should create a new session with github_copilot acpServerType', async () => {
      const wsId = await createWorkspace(controllerId);
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'github_copilot', workspaceId: wsId } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.createSession.session.id).toBeDefined();
      expect(body.data.createSession.session.status).toBe('creating');
      expect(body.data.createSession.session.acpServerType).toBe('github_copilot');
    });

    it('should create a new session with claude_code acpServerType', async () => {
      const wsId = await createWorkspace(controllerId);
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'claude_code', workspaceId: wsId } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.createSession.session.id).toBeDefined();
      expect(body.data.createSession.session.status).toBe('creating');
      expect(body.data.createSession.session.acpServerType).toBe('claude_code');
    });

    it('should create a new session with gemini_cli acpServerType', async () => {
      const wsId = await createWorkspace(controllerId);
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'gemini_cli', workspaceId: wsId } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.createSession.session.id).toBeDefined();
      expect(body.data.createSession.session.status).toBe('creating');
      expect(body.data.createSession.session.acpServerType).toBe('gemini_cli');
    });

    it('should create a new session with codex acpServerType', async () => {
      const wsId = await createWorkspace(controllerId);
      const res = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'codex', workspaceId: wsId } },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.createSession.session.id).toBeDefined();
      expect(body.data.createSession.session.status).toBe('creating');
      expect(body.data.createSession.session.acpServerType).toBe('codex');
    });
  });

  describe('sessions query', () => {
    it('should return sessions list', async () => {
      const res = await gqlRequest(SESSIONS_QUERY, undefined, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(Array.isArray(body.data.sessions)).toBe(true);
      expect(body.data.sessions.length).toBeGreaterThan(0);
    });
  });

  describe('session query', () => {
    it('should return session by id', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const res = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.session.id).toBe(sessionId);
    });

    it('should return null for non-existent session', async () => {
      const res = await gqlRequest(
        SESSION_QUERY,
        { id: '000000000000000000000000' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.session).toBeNull();
    });
  });

  describe('sendSessionMessage', () => {
    it('should send a message to session', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const res = await gqlRequest(
        SEND_SESSION_MESSAGE,
        { sessionId, content: JSON.stringify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hello agent' } }), type: 'text' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.sendSessionMessage.direction).toBe('input');
      expect(body.data.sendSessionMessage.content.sessionUpdate).toBe('user_message_chunk');
      expect(body.data.sendSessionMessage.content.content.text).toBe('Hello agent');
      expect(body.data.sendSessionMessage.type).toBe('text');
    });

    it('should reject sending to non-existent session', async () => {
      const res = await gqlRequest(
        SEND_SESSION_MESSAGE,
        { sessionId: '000000000000000000000000', content: 'test', type: 'text' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
    });

    it('start 完成前发送的消息应排队，会话激活后补发给 controller（验收#3 回归）', async () => {
      // 独立 fake controller：手动控制 acp:start:result 时机，模拟 harness 慢启动
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `queue-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const freshRawKey = (await keyRes.json()).data.createControllerKey.rawKey;
      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'queue-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = (await createRes.json()).data.createSession.session.id;
      const startData = await startEvent;

      // 会话尚未激活（故意不回 acp:start:result）时立即发消息
      const sendRes = await gqlRequest(
        SEND_SESSION_MESSAGE,
        { sessionId, content: '排队消息', type: 'text' },
        authToken,
      );
      expect((await sendRes.json()).errors).toBeUndefined();

      // 激活前不应转发给 controller（排队中）
      let receivedEarly = false;
      client.on('acp:message', () => { receivedEarly = true; });
      await new Promise((r) => setTimeout(r, 800));
      expect(receivedEarly).toBe(false);

      // start 完成 → 排队消息按序补发
      const messageEvent = waitForEvent<{ sessionId: string; message: { type: string; content: string } }>(
        client,
        'acp:message',
        10000,
      );
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_queue_${Date.now()}`,
      });
      const msg = await messageEvent;
      expect(msg.sessionId).toBe(sessionId);
      expect(msg.message.content).toContain('排队消息');

      client.disconnect();
    }, 20000);
  });

  describe('sessionMessages query', () => {
    it('should return messages for a session', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      await gqlRequest(
        SEND_SESSION_MESSAGE,
        { sessionId, content: JSON.stringify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'test message' } }), type: 'text' },
        authToken,
      );

      const res = await gqlRequest(
        SESSION_MESSAGES_QUERY,
        { sessionId, limit: 10 },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(Array.isArray(body.data.sessionMessages)).toBe(true);
      expect(body.data.sessionMessages.length).toBeGreaterThan(0);
      expect(body.data.sessionMessages[0].content.sessionUpdate).toBe('user_message_chunk');
    });

    it('should reject query for non-existent session', async () => {
      const res = await gqlRequest(
        SESSION_MESSAGES_QUERY,
        { sessionId: '000000000000000000000000', limit: 10 },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
    });
  });

  describe('closeSession', () => {
    it('should close a session', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const res = await gqlRequest(CLOSE_SESSION, { id: sessionId }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.closeSession).toBe(true);

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('ended');
    });
  });

  describe('deleteSession', () => {
    it('should delete a session', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const res = await gqlRequest(DELETE_SESSION, { id: sessionId }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.deleteSession).toBe(true);

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session).toBeNull();
    });
  });

  describe('resumeSession', () => {
    beforeEach(async () => {
      await clearWorkspaces(controllerId);
    });

    it('should reject resumeSession without auth', async () => {
      const res = await gqlRequest(RESUME_SESSION, { id: '000000000000000000000000' });
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should return error for non-existent session', async () => {
      const res = await gqlRequest(
        RESUME_SESSION,
        { id: '000000000000000000000000' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.resumeSession.success).toBe(false);
      expect(body.data.resumeSession.status).toBe('ended');
      expect(body.data.resumeSession.error).toBe('Session not found');
    });

    it('should return error when session is not ended', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      // Session is in 'creating' state, not ended
      const res = await gqlRequest(RESUME_SESSION, { id: sessionId }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.resumeSession.success).toBe(false);
      expect(body.data.resumeSession.status).toBe('creating');
      expect(body.data.resumeSession.error).toBe('Session is not ended');
    });

    it('should return success and status connecting for ended session', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      // Close to get ended status
      await gqlRequest(CLOSE_SESSION, { id: sessionId }, authToken);

      const res = await gqlRequest(RESUME_SESSION, { id: sessionId }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.resumeSession.success).toBe(true);
      expect(body.data.resumeSession.status).toBe('connecting');
    });
  });

  describe('acpCapabilities query', () => {
    let capControllerId = '';
    let capClient: ClientSocket;

    beforeAll(async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `cap-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const capKey = keyBody.data.createControllerKey.rawKey;

      capClient = createClient();
      const registered = waitForEvent<{ controllerId: string }>(capClient, 'registered');
      capClient.emit('register', { key: capKey, hostname: 'cap-test-host', version: '2.0.0' });
      const regData = await registered;
      capControllerId = regData.controllerId;
    });

    afterAll(() => {
      capClient?.disconnect();
    });

    it('should reject query without token', async () => {
      const res = await gqlRequest(
        ACP_CAPABILITIES_QUERY,
        { controllerId: capControllerId },
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should return capabilities for controller', async () => {
      const res = await gqlRequest(
        ACP_CAPABILITIES_QUERY,
        { controllerId: capControllerId },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(Array.isArray(body.data.acpCapabilities)).toBe(true);
      if (body.data.acpCapabilities.length > 0) {
        expect(body.data.acpCapabilities[0]).toHaveProperty('checkedAt');
      }
    }, 20_000);

    it('should reject query for non-existent controller', async () => {
      const res = await gqlRequest(
        ACP_CAPABILITIES_QUERY,
        { controllerId: '000000000000000000000000' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
    });
  });

  describe('refreshAcpCapabilities mutation', () => {
    let refreshControllerId = '';
    let refreshClient: ClientSocket;

    beforeAll(async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `refresh-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const key = keyBody.data.createControllerKey.rawKey;

      refreshClient = createClient();
      const registered = waitForEvent<{ controllerId: string }>(refreshClient, 'registered');
      refreshClient.emit('register', { key, hostname: 'refresh-test-host', version: '2.0.0' });
      const regData = await registered;
      refreshControllerId = regData.controllerId;
    });

    afterAll(() => {
      refreshClient?.disconnect();
    });

    it('should reject mutation without token', async () => {
      const res = await gqlRequest(
        REFRESH_ACP_CAPABILITIES_MUTATION,
        { controllerId: refreshControllerId },
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should reject mutation for non-existent controller', async () => {
      const res = await gqlRequest(
        REFRESH_ACP_CAPABILITIES_MUTATION,
        { controllerId: '000000000000000000000000' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeDefined();
    });

    it('should return capabilities after refresh', async () => {
      const res = await gqlRequest(
        REFRESH_ACP_CAPABILITIES_MUTATION,
        { controllerId: refreshControllerId },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(Array.isArray(body.data.refreshAcpCapabilities)).toBe(true);
      if (body.data.refreshAcpCapabilities.length > 0) {
        expect(body.data.refreshAcpCapabilities[0]).toHaveProperty('checkedAt');
      }
    }, 20_000);
  });

  describe('setSessionConfigOption mutation', () => {
    it('should reject without auth', async () => {
      const res = await gqlRequest(SET_SESSION_CONFIG_OPTION, {
        sessionId: '000000000000000000000000',
        configId: 'autosave',
        value: 'true',
      });
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should return false for non-existent session', async () => {
      const res = await gqlRequest(SET_SESSION_CONFIG_OPTION, {
        sessionId: '000000000000000000000000',
        configId: 'autosave',
        value: 'true',
      }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.setSessionConfigOption).toBe(false);
    });

    it('should return false when session is not idling', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      // Session is in 'creating' (not idling) — mutation should return false
      const res = await gqlRequest(SET_SESSION_CONFIG_OPTION, {
        sessionId,
        configId: 'autosave',
        value: 'true',
      }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.setSessionConfigOption).toBe(false);
    });

    it('should publish acp:set-config-option to controller when session is idling', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `cfgopt-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'cfgopt-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = (await createRes.json()).data.createSession.session.id;

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_cfgopt_${Date.now()}`,
        configOptions: [
          { id: 'autosave', name: 'Autosave', type: 'boolean', currentValue: 'false' },
        ],
      });
      await new Promise((r) => setTimeout(r, 500));

      // Verify session is idling
      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('idling');

      // Listen for acp:set-config-option on the controller socket
      const setOptionEvent = waitForEvent<{
        sessionId: string;
        configId: string;
        value: boolean;
      }>(client, 'acp:set-config-option', 10000);

      const res = await gqlRequest(SET_SESSION_CONFIG_OPTION, {
        sessionId,
        configId: 'autosave',
        value: 'true',
      }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.setSessionConfigOption).toBe(true);

      const setData = await setOptionEvent;
      expect(setData.sessionId).toBe(sessionId);
      expect(setData.configId).toBe('autosave');
      // D1 类型权威：boolean 配置项由服务端归一为布尔值下发（'true' → true）
      expect(setData.value).toBe(true);

      client.disconnect();
    });
  });

  describe('deleteHistorySession mutation', () => {
    it('should reject without auth', async () => {
      const res = await gqlRequest(DELETE_HISTORY_SESSION, {
        sessionId: '000000000000000000000000',
        syncAgent: false,
      });
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should return error for non-existent session', async () => {
      const res = await gqlRequest(DELETE_HISTORY_SESSION, {
        sessionId: '000000000000000000000000',
        syncAgent: false,
      }, authToken);
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Session not found');
    });

    it('should delete local session with syncAgent=false without syncing to agent', async () => {
      const wsId = await createWorkspace(controllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = (await createRes.json()).data.createSession.session.id;

      const res = await gqlRequest(DELETE_HISTORY_SESSION, {
        sessionId,
        syncAgent: false,
      }, authToken);
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.deleteHistorySession.success).toBe(true);
      expect(body.data.deleteHistorySession.syncedToAgent).toBe(false);

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session).toBeNull();
    });

    it('should sync delete to agent when externalSessionId present and controller supports it', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `delhist-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'delhist-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = (await createRes.json()).data.createSession.session.id;

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_delhist_${Date.now()}`,
      });
      await new Promise((r) => setTimeout(r, 500));

      // 存活会话删除前必须先停 ACP 进程：fake controller 像真实 controller 一样 ack acp:stop
      const stopEvent = waitForEvent<{ sessionId: string; ackRequired?: boolean }>(client, 'acp:stop', 10000);
      client.on('acp:stop', (data: { sessionId: string }) => {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_delete' });
      });

      // Listen for acp:delete-history-session on the controller socket
      const deleteEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
        externalSessionId: string;
        serverType: string;
      }>(client, 'acp:delete-history-session', 10000);

      const deletePromise = gqlRequest(DELETE_HISTORY_SESSION, {
        sessionId,
        syncAgent: true,
      }, authToken);

      // 先收到 acp:stop（停 ACP 进程），再收到 acp:delete-history-session（同步历史删除）
      const stopData = await stopEvent;
      expect(stopData.sessionId).toBe(sessionId);

      const deleteData = await deleteEvent;
      expect(deleteData.sessionId).toBe(sessionId);
      expect(deleteData.externalSessionId).toBeDefined();

      client.emit('acp:delete-history-session:result', {
        requestId: deleteData.requestId,
        sessionId: deleteData.sessionId,
        success: true,
        supported: true,
      });

      const body = await (await deletePromise).json();
      expect(body.errors).toBeUndefined();
      expect(body.data.deleteHistorySession.success).toBe(true);
      expect(body.data.deleteHistorySession.syncedToAgent).toBe(true);

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session).toBeNull();

      client.disconnect();
    });
  });
});

describe('Session SSE API', () => {
  beforeAll(async () => {
    if (!authToken) {
      authToken = await newUserToken();
      const ctrl = await createKeyAndRegisterController(authToken);
      rawKey = ctrl.rawKey;
      controllerId = ctrl.controllerId;
    }
    await clearWorkspaces(controllerId);
  });

  it('should return 401 for unauthenticated SSE request', async () => {
    const res = await fetch(`${SSE_BASE_URL}/api/session/000000000000000000000000/stream`);
    expect(res.status).toBe(401);
  });

  it('should return 404 for non-existent session', async () => {
    const res = await fetch(`${SSE_BASE_URL}/api/session/000000000000000000000000/stream`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status).toBe(404);
  });

  it('should establish SSE connection for valid session', async () => {
    const wsId = await createWorkspace(controllerId);
    const createRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
      authToken,
    );
    const createBody = await createRes.json();
    const sessionId = createBody.data.createSession.session.id;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    const res = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
      headers: { Authorization: `Bearer ${authToken}`, 'Accept-Encoding': 'identity' },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const { value } = await reader.read();
    const text = decoder.decode(value);
    expect(text).toContain('"type":"history"');

    // Verify history event contains at most 25 messages
    const historyMatch = text.match(/data: ({.*?"type":"history".*?})\n/);
    if (historyMatch) {
      const historyData = JSON.parse(historyMatch[1]);
      expect(historyData.data.length).toBeLessThanOrEqual(25);
    }

    reader.cancel();
    controller.abort();
  });

  it('should include modes in initial SSE status event after ACP start with modes', async () => {
    const keyRes = await gqlRequest(
      CREATE_KEY,
      { input: { name: `sse-modes-key-${Date.now()}`, type: 'local' } },
      authToken,
    );
    const keyBody = await keyRes.json();
    const freshRawKey = keyBody.data.createControllerKey.rawKey;

    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: freshRawKey, hostname: 'sse-modes-host', version: '2.0.0' });
    const regData = await registered;
    const freshControllerId = regData.controllerId;

    const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
    const wsId = await createWorkspace(freshControllerId);
    const createRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
      authToken,
    );
    const sessionId = (await createRes.json()).data.createSession.session.id;

    const startData = await startEvent;
    client.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_sse_modes_${Date.now()}`,
      modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
      currentModeId: 'code',
      currentModel: { id: 'gpt-4', name: 'GPT-4' },
    });
    await new Promise((r) => setTimeout(r, 500));

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    const res = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
      headers: { Authorization: `Bearer ${authToken}`, 'Accept-Encoding': 'identity' },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const { value } = await reader.read();
    const text = decoder.decode(value);

    // Find the initial status event (before history)
    const events = text.split('\n').filter((l) => l.startsWith('data: '));
    const statusEvent = events
      .map((l) => JSON.parse(l.slice(6)))
      .find((e) => e.type === 'status');
    expect(statusEvent).toBeDefined();
    expect(statusEvent.data.status).toBe('idling');
    expect(statusEvent.data.modes).toBeDefined();
    expect(statusEvent.data.modes[0].id).toBe('code');
    expect(statusEvent.data.modes[0].name).toBe('Code');
    expect(statusEvent.data.currentModeId).toBe('code');
    expect(statusEvent.data.currentModel).toBeDefined();
    expect(statusEvent.data.currentModel.id).toBe('gpt-4');

    reader.cancel();
    controller.abort();
    client.disconnect();
  }, 20_000);

  it('should stream rapidly emitted messages in arrival order', async () => {
    const keyRes = await gqlRequest(
      CREATE_KEY,
      { input: { name: `sse-order-key-${Date.now()}`, type: 'local' } },
      authToken,
    );
    const keyBody = await keyRes.json();
    const freshRawKey = keyBody.data.createControllerKey.rawKey;

    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: freshRawKey, hostname: 'sse-order-host', version: '2.0.0' });
    const regData = await registered;
    const freshControllerId = regData.controllerId;

    const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
    const wsId = await createWorkspace(freshControllerId);
    const createRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
      authToken,
    );
    const sessionId = (await createRes.json()).data.createSession.session.id;

    const startData = await startEvent;
    client.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_sse_order_${Date.now()}`,
    });
    await new Promise((r) => setTimeout(r, 500));

    const controller = new AbortController();
    const res = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
      headers: { Authorization: `Bearer ${authToken}`, 'Accept-Encoding': 'identity' },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);

    // 等待 SSE 订阅就绪后，高频连发 5 条消息（模拟 agent 快速输出）
    await new Promise((r) => setTimeout(r, 500));
    for (let i = 1; i <= 5; i++) {
      client.emit('acp:message', {
        sessionId,
        message: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `seq-${i}` },
        },
      });
    }

    // 收集 SSE 推送的 message 事件
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const received: string[] = [];
    const deadline = Date.now() + 8000;
    while (received.length < 5 && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const evt = JSON.parse(line.slice(6));
        if (evt.type !== 'message' || typeof evt.data?.content !== 'string') continue;
        if (!evt.data.content.includes('seq-')) continue;
        const update = JSON.parse(evt.data.content);
        received.push(update.content.text);
      }
    }

    reader.cancel();
    controller.abort();
    client.disconnect();

    expect(received).toEqual(['seq-1', 'seq-2', 'seq-3', 'seq-4', 'seq-5']);
  }, 20_000);

  it('should return non-empty modes and models in both GraphQL and SSE after acp:start:result', async () => {
    const keyRes = await gqlRequest(
      CREATE_KEY,
      { input: { name: `modes-both-key-${Date.now()}`, type: 'local' } },
      authToken,
    );
    const keyBody = await keyRes.json();
    const freshRawKey = keyBody.data.createControllerKey.rawKey;

    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: freshRawKey, hostname: 'modes-both-host', version: '2.0.0' });
    const regData = await registered;
    const freshControllerId = regData.controllerId;

    const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
    const wsId = await createWorkspace(freshControllerId);
    const createRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
      authToken,
    );
    const sessionId = (await createRes.json()).data.createSession.session.id;

    const startData = await startEvent;
    client.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_modes_both_${Date.now()}`,
      modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
      currentModeId: 'code',
      currentModel: { id: 'gpt-4', name: 'GPT-4', provider: 'openai' },
      availableModels: [{ id: 'gpt-4', name: 'GPT-4', provider: 'openai' }],
      currentModelId: 'gpt-4',
    });
    // Wait for controller-api to process and save to DB
    await new Promise((r) => setTimeout(r, 500));

    // 1) Verify GraphQL returns non-empty modes/models
    const gqlRes = await gqlRequest(SESSION_WITH_MODES_QUERY, { id: sessionId }, authToken);
    const gqlBody = await gqlRes.json();
    expect(gqlBody.errors).toBeUndefined();
    const session = gqlBody.data.session;
    expect(session.status).toBe('idling');

    expect(session.modes).toBeDefined();
    expect(session.modes.length).toBeGreaterThan(0);
    expect(session.modes[0].id).toBe('code');
    expect(session.modes[0].name).toBe('Code');

    expect(session.currentModeId).toBe('code');

    expect(session.currentModel).toBeDefined();
    expect(session.currentModel.id).toBe('gpt-4');
    expect(session.currentModel.name).toBe('GPT-4');

    expect(session.availableModels).toBeDefined();
    expect(session.availableModels.length).toBeGreaterThan(0);
    expect(session.availableModels[0].id).toBe('gpt-4');
    expect(session.availableModels[0].name).toBe('GPT-4');

    expect(session.currentModelId).toBe('gpt-4');

    // 2) Verify SSE initial status event also contains non-empty modes/models
    const sseController = new AbortController();
    const sseTimeout = setTimeout(() => sseController.abort(), 3000);
    const sseRes = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
      headers: { Authorization: `Bearer ${authToken}`, 'Accept-Encoding': 'identity' },
      signal: sseController.signal,
    });
    clearTimeout(sseTimeout);

    expect(sseRes.status).toBe(200);
    const sseReader = sseRes.body!.getReader();
    const sseDecoder = new TextDecoder();
    const { value: sseValue } = await sseReader.read();
    const sseText = sseDecoder.decode(sseValue);

    const sseEvents = sseText.split('\n').filter((l) => l.startsWith('data: '));
    const sseStatusEvent = sseEvents
      .map((l) => JSON.parse(l.slice(6)))
      .find((e) => e.type === 'status');
    expect(sseStatusEvent).toBeDefined();
    expect(sseStatusEvent.data.status).toBe('idling');

    expect(sseStatusEvent.data.modes).toBeDefined();
    expect(sseStatusEvent.data.modes.length).toBeGreaterThan(0);
    expect(sseStatusEvent.data.modes[0].id).toBe('code');

    expect(sseStatusEvent.data.currentModeId).toBe('code');

    expect(sseStatusEvent.data.currentModel).toBeDefined();
    expect(sseStatusEvent.data.currentModel.id).toBe('gpt-4');

    expect(sseStatusEvent.data.availableModels).toBeDefined();
    expect(sseStatusEvent.data.availableModels.length).toBeGreaterThan(0);

    expect(sseStatusEvent.data.currentModelId).toBe('gpt-4');

    sseReader.cancel();
    sseController.abort();
    client.disconnect();
  }, 30_000);
});

  describe('Session WebSocket ACP Events', () => {
  beforeAll(async () => {
    if (!authToken) {
      authToken = await newUserToken();
      const ctrl = await createKeyAndRegisterController(authToken);
      rawKey = ctrl.rawKey;
      controllerId = ctrl.controllerId;
    }

    // Clean up workspaces to avoid hitting MAX_WORKSPACES limit
    await clearWorkspaces(controllerId);
  });

  it('should handle acp:check result from controller', async () => {
    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: rawKey, hostname: 'sess-test-host', version: '2.0.0' });
    await registered;

    // Controller sends acp:check:result (simulating response to server's acp:check)
    client.emit('acp:check:result', {
      requestId: 'test-req-1',
      servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
    });

    await new Promise((r) => setTimeout(r, 200));
    client.disconnect();
  });

  it('should handle acp:check result with multiple servers from controller', async () => {
    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: rawKey, hostname: 'sess-test-host', version: '2.0.0' });
    await registered;

    client.emit('acp:check:result', {
      requestId: 'test-req-multi',
      servers: [
        { type: 'opencode', available: true, version: '1.0.0' },
        { type: 'github_copilot', available: true, version: '2.0.0' },
      ],
    });

    await new Promise((r) => setTimeout(r, 200));
    client.disconnect();
  });

  it('should handle acp:start and acp:stop flow', async () => {
    const client = createClient();
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: rawKey, hostname: 'sess-test-host', version: '2.0.0' });
    await registered;

    // Listen for acp:start BEFORE creating session
    const startEvent = waitForEvent<{ requestId: string; sessionId: string; serverType: string; cwd: string }>(client, 'acp:start');

    // Create session → triggers acp:start via Redis
    const wsId = await createWorkspace(controllerId);
    const createRes = await gqlRequest(
      CREATE_SESSION,
      { input: { controllerId, acpServerType: 'opencode', workspaceId: wsId } },
      authToken,
    );
    const createBody = await createRes.json();
    const sessionId = createBody.data.createSession.session.id;

    const startData = await startEvent;
    expect(startData.sessionId).toBe(sessionId);
    expect(startData.serverType).toBe('opencode');

    // Simulate controller responding with success
    client.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
    });

    await new Promise((r) => setTimeout(r, 300));

    client.disconnect();
  });

  describe('setSessionMode', () => {
    it('should reject setSessionMode without auth', async () => {
      const res = await gqlRequest(SET_SESSION_MODE, {
        sessionId: '000000000000000000000000',
        modeId: 'mode-1',
      });
      const body = await res.json();
      expect(body.errors).toBeDefined();
      expect(body.errors[0].message).toBe('Not authenticated');
    });

    it('should return false for setSessionMode on non-idling session', async () => {
      // Register controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `setmode-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'setmode-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      // Create session — status will be 'creating' (not idling)
      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const startData = await startEvent;

      // Session is still 'connecting' (not yet responded) — setSessionMode should fail
      const res = await gqlRequest(
        SET_SESSION_MODE,
        { sessionId, modeId: 'mode-1' },
        authToken,
      );
      const body = await res.json();
      expect(body.errors).toBeUndefined();
      expect(body.data.setSessionMode).toBe(false);

      // Now respond with acp:start:result to clean up
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
      });
      await new Promise((r) => setTimeout(r, 300));
      client.disconnect();
    });

    it('should handle setSessionMode on idling session via resume flow', async () => {
      // Register controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `setmode-idle-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'setmode-idle-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      // 生命周期命令（start/stop/resume）按序串行处理：close 的 acp:stop 未 ack 会阻塞后续 resume
      client.on('acp:stop', (data: { sessionId: string }) => {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
      });

      // Create session with modes in start result
      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_setmode_${Date.now()}`,
        modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
        currentModeId: 'code',
        currentModel: { id: 'gpt-4', name: 'GPT-4' },
      });
      await new Promise((r) => setTimeout(r, 500));

      // Verify modes are in the session
      let sessionRes = await gqlRequest(SESSION_WITH_MODES_QUERY, { id: sessionId }, authToken);
      let sessionBody = await sessionRes.json();
      expect(sessionBody.errors).toBeUndefined();
      expect(sessionBody.data.session.status).toBe('idling');
      expect(sessionBody.data.session.modes).toBeDefined();
      expect(sessionBody.data.session.modes[0].id).toBe('code');
      expect(sessionBody.data.session.currentModeId).toBe('code');
      expect(sessionBody.data.session.currentModel.id).toBe('gpt-4');

      // Close session to get ended status
      await gqlRequest(CLOSE_SESSION, { id: sessionId }, authToken);

      // Resume into idling state
      const resumeEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:resume', 10000);
      await gqlRequest(RESUME_SESSION, { id: sessionId }, authToken);

      const resumeData = await resumeEvent;
      client.emit('acp:resume:result', {
        requestId: resumeData.requestId,
        sessionId,
        success: true,
      });
      await new Promise((r) => setTimeout(r, 500));

      // Verify session is idling
      sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('idling');

      // Call setSessionMode — should return true (async, no sync result)
      const modeRes = await gqlRequest(
        SET_SESSION_MODE,
        { sessionId, modeId: 'code' },
        authToken,
      );
      const modeBody = await modeRes.json();
      expect(modeBody.errors).toBeUndefined();
      // Returns true because it validated session ownership + idling status
      expect(modeBody.data.setSessionMode).toBe(true);

      client.disconnect();
    });
  });

  describe('End-to-end: createSession → acp:start → controller respond → verify status', () => {
    it('should create github_copilot session and send acp:start with correct serverType', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `e2e-gc-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'e2e-gc-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
        serverType: string;
        cwd: string;
      }>(client, 'acp:start', 10000);

      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'github_copilot', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;
      expect(createBody.data.createSession.session.acpServerType).toBe('github_copilot');

      const startData = await startEvent;
      expect(startData.sessionId).toBe(sessionId);
      expect(startData.serverType).toBe('github_copilot');

      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_gc_${Date.now()}`,
      });

      await new Promise((r) => setTimeout(r, 500));

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('idling');

      client.disconnect();
    });

    it('should update session status to idling after controller responds', async () => {
      // 1. Register a fresh controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `e2e-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'e2e-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      // 2. Listen for acp:start BEFORE creating session
      const startEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
        serverType: string;
        cwd: string;
      }>(client, 'acp:start', 10000);

      // 3. Create session via GraphQL → triggers acp:start via Redis
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;
      expect(createBody.data.createSession.session.status).toBe('creating');

      // 4. Fake controller receives acp:start and responds
      const startData = await startEvent;
      expect(startData.sessionId).toBe(sessionId);
      expect(startData.serverType).toBe('opencode');

      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_${Date.now()}`,
      });

      // 5. Wait for controller-api to process and update MongoDB
      await new Promise((r) => setTimeout(r, 500));

      // 6. Verify session status changed to idling via GraphQL query

      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.errors).toBeUndefined();
      expect(sessionBody.data.session.status).toBe('idling');
      expect(sessionBody.data.session.externalSessionId).toBeDefined();

      client.disconnect();
    });

    it('should update session status to ended when controller reports failure', async () => {
      // Register a fresh controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `e2e-fail-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'e2e-fail-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
      }>(client, 'acp:start', 10000);

      // Create session
      const wsId2 = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId2 } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      // Controller responds with failure
      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: false,
        error: 'OpenCode not installed',
      });

      await new Promise((r) => setTimeout(r, 500));

      // Verify session status changed to ended
      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('ended');

      client.disconnect();
    });

    it('should handle acp:resume flow: create → acp:start → close → resume → acp:resume → verify idling', async () => {
      // 1. Register a fresh controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `resume-e2e-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'resume-e2e-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      // 生命周期命令（start/stop/resume）按序串行处理：close 的 acp:stop 未 ack 会阻塞后续 resume，
      // fake controller 须像真实 controller 一样 ack acp:stop
      client.on('acp:stop', (data: { sessionId: string }) => {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
      });

      // 2. Create session and start ACP
      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = createRes.status === 200
        ? (await createRes.json()).data.createSession.session.id
        : '';

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_resume_${Date.now()}`,
      });
      await new Promise((r) => setTimeout(r, 300));

      // 3. Close the session
      await gqlRequest(CLOSE_SESSION, { id: sessionId }, authToken);

      // Verify ended
      let sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      let sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('ended');

      // 4. Listen for acp:resume
      const resumeEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
        externalSessionId: string;
      }>(client, 'acp:resume', 10000);

      // 5. Call resumeSession mutation
      const resumeRes = await gqlRequest(RESUME_SESSION, { id: sessionId }, authToken);
      const resumeBody = await resumeRes.json();
      expect(resumeBody.errors).toBeUndefined();
      expect(resumeBody.data.resumeSession.success).toBe(true);
      expect(resumeBody.data.resumeSession.status).toBe('connecting');

      // 6. Fake controller receives acp:resume
      const resumeData = await resumeEvent;
      expect(resumeData.sessionId).toBe(sessionId);

      client.emit('acp:resume:result', {
        requestId: resumeData.requestId,
        sessionId,
        success: true,
      });

      // 7. Wait for controller-api to process and verify idling
      await new Promise((r) => setTimeout(r, 500));

      sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('idling');

      client.disconnect();
    });

    it('should handle acp:resume failure: resume → controller reports failure → verify ended with error', async () => {
      // Register fresh controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `resume-fail-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'resume-fail-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      // 生命周期命令（start/stop/resume）按序串行处理：close 的 acp:stop 未 ack 会阻塞后续 resume，
      // fake controller 须像真实 controller 一样 ack acp:stop
      client.on('acp:stop', (data: { sessionId: string }) => {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
      });

      // Create session + acp:start
      const startEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:start', 10000);
      const wsId = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId } },
        authToken,
      );
      const sessionId = createRes.status === 200
        ? (await createRes.json()).data.createSession.session.id
        : '';

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_resume_fail_${Date.now()}`,
      });
      await new Promise((r) => setTimeout(r, 300));

      // Close session
      await gqlRequest(CLOSE_SESSION, { id: sessionId }, authToken);

      // Resume
      const resumeEvent = waitForEvent<{ requestId: string; sessionId: string }>(client, 'acp:resume', 10000);
      await gqlRequest(RESUME_SESSION, { id: sessionId }, authToken);

      const resumeData = await resumeEvent;
      client.emit('acp:resume:result', {
        requestId: resumeData.requestId,
        sessionId,
        success: false,
        error: 'ACP_SESSION_EXPIRED',
      });

      // Verify ended
      await new Promise((r) => setTimeout(r, 500));
      const sessionRes = await gqlRequest(SESSION_QUERY, { id: sessionId }, authToken);
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.status).toBe('ended');

      client.disconnect();
    });

    it('should forward input message to controller and persist output', async () => {
      // Register controller
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `e2e-msg-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'e2e-msg-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const startEvent = waitForEvent<{
        requestId: string;
        sessionId: string;
      }>(client, 'acp:start', 10000);

      // Create and start session
      const wsId3 = await createWorkspace(freshControllerId);
      const createRes = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId: freshControllerId, acpServerType: 'opencode', workspaceId: wsId3 } },
        authToken,
      );
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;

      const startData = await startEvent;
      client.emit('acp:start:result', {
        requestId: startData.requestId,
        sessionId,
        success: true,
      });

      await new Promise((r) => setTimeout(r, 300));

      // Listen for acp:message from controller-api (forwarded via Redis session:message)
      const messageEvent = waitForEvent<{
        sessionId: string;
        message: { type: string; content: string };
      }>(client, 'acp:message', 5000);

      const msgContent = JSON.stringify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hello agent' } });
      // Send message via GraphQL → controller-api forwards to controller
      const msgRes = await gqlRequest(
        SEND_SESSION_MESSAGE,
        { sessionId, content: msgContent, type: 'text' },
        authToken,
      );
      const msgBody = await msgRes.json();
      expect(msgBody.data.sendSessionMessage.direction).toBe('input');
      // agent-api stores content as parsed JSON object
      expect(msgBody.data.sendSessionMessage.content.sessionUpdate).toBe('user_message_chunk');
      expect(msgBody.data.sendSessionMessage.content.content.text).toBe('Hello agent');

      // Fake controller receives the message
      const msgData = await messageEvent;
      expect(msgData.sessionId).toBe(sessionId);
      // controller-api forwards the raw user content string
      expect(msgData.message.content).toBe('Hello agent');

      // Simulate controller sending output back (ACP SDK format)
      client.emit('acp:message', {
        sessionId,
        message: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello human' },
        },
      });

      await new Promise((r) => setTimeout(r, 500));

      // Verify output message persisted
      const messagesRes = await gqlRequest(
        SESSION_MESSAGES_QUERY,
        { sessionId, limit: 10 },
        authToken,
      );
      const messagesBody = await messagesRes.json();
      const messages = messagesBody.data.sessionMessages;
      expect(messages.length).toBeGreaterThanOrEqual(2);

      const inputMsg = messages.find((m: { direction: string; content: Record<string, unknown> }) => m.direction === 'input');
      const outputMsg = messages.find((m: { direction: string; content: Record<string, unknown> }) => m.direction === 'output');
      expect(inputMsg).toBeDefined();
      expect(outputMsg).toBeDefined();
      // Content is now stored as JSON object, not string
      expect(outputMsg.content.sessionUpdate).toBe('agent_message_chunk');
      expect(outputMsg.content.content.text).toBe('Hello human');

      client.disconnect();
    });
  });

  describe('createSession with enableWorktree', () => {
    const CREATE_SESSION_WITH_WORKTREE = `
      mutation CreateSession($input: CreateSessionInput!) {
        createSession(input: $input) {
          session {
            id userId controllerId controllerName acpServerType status
            externalSessionId cwd worktreePath worktreeBranch createdAt updatedAt endedAt
          }
        }
      }
    `;

    it('should create session with enableWorktree and wait for git:worktree:add', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `wt-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      // 现代控制器上报 homeDir（契约 §2.1 注册载荷）：agent-api 供给 Worktree 时会把
      // `~` 形态路径绝对化（#760 D6），未上报 homeDir 且仍含 `~` 会显式拒绝。
      client.emit('register', {
        key: freshRawKey,
        hostname: 'wt-test-host',
        version: '2.0.0',
        homeDir: '/home/fake',
        platform: 'linux',
      });
      const regData = await registered;
      const freshControllerId = regData.controllerId;

      const wsId = await createWorkspace(freshControllerId);
      const wsRes = await gqlRequest(
        `
          mutation SetDefaultBranch($id: ID!, $defaultBranch: String!) {
            setWorkspaceDefaultBranch(id: $id, defaultBranch: $defaultBranch) {
              id defaultBranch
            }
          }
        `,
        { id: wsId, defaultBranch: 'main' },
        authToken,
      );
      expect(wsRes.status).toBe(200);

      const worktreeAdd = waitForEvent<{
        requestId: string;
        repoPath: string;
        worktreePath: string;
        branch: string;
      }>(client, 'git:worktree:add', 10000);

      const createPromise = gqlRequest(
        CREATE_SESSION_WITH_WORKTREE,
        {
          input: {
            controllerId: freshControllerId,
            acpServerType: 'opencode',
            workspaceId: wsId,
            enableWorktree: true,
            worktreeBranchSuffix: 'feat/new-feature',
          },
        },
        authToken,
      );

      const wtData = await worktreeAdd;
      expect(wtData.repoPath).toBeDefined();
      expect(wtData.worktreePath).toContain('worktrees');
      expect(wtData.branch).toContain('feat/new-feature');

      // 控制器按自身 homeDir 展开 `~` 后回传绝对路径（与真实 agent-controller 一致）
      const absoluteWorktreePath = wtData.worktreePath.replace(/^~\//, '/home/fake/');
      client.emit('git:worktree:add:result', {
        requestId: wtData.requestId,
        success: true,
        path: absoluteWorktreePath,
        branch: wtData.branch,
      });

      const createRes = await createPromise;
      const createBody = await createRes.json();
      const sessionId = createBody.data.createSession.session.id;
      expect(createBody.data.createSession.session.status).toBe('creating');

      await new Promise((r) => setTimeout(r, 500));

      const sessionRes = await gqlRequest(
        `query Session($id: ID!) { session(id: $id) { id worktreePath worktreeBranch status } }`,
        { id: sessionId },
        authToken,
      );
      const sessionBody = await sessionRes.json();
      expect(sessionBody.data.session.worktreePath).toBe(absoluteWorktreePath);
      expect(sessionBody.data.session.worktreeBranch).toBe(wtData.branch);

      client.disconnect();
    }, 30000);

    it('should create session with enableWorktree and custom branch suffix', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `wt-custom-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'wt-custom-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;
      const wsId = await createWorkspace(freshControllerId);

      const worktreeAdd = waitForEvent<{
        requestId: string;
        branch: string;
      }>(client, 'git:worktree:add', 10000);

      const createPromise = gqlRequest(
        CREATE_SESSION_WITH_WORKTREE,
        {
          input: {
            controllerId: freshControllerId,
            acpServerType: 'opencode',
            workspaceId: wsId,
            enableWorktree: true,
            worktreeBranchSuffix: 'custom-branch',
          },
        },
        authToken,
      );

      const wtData = await worktreeAdd;
      expect(wtData.branch).toContain('custom-branch');

      client.emit('git:worktree:add:result', {
        requestId: wtData.requestId,
        success: true,
        path: '/tmp/worktree',
        branch: wtData.branch,
      });

      await createPromise;
      client.disconnect();
    }, 30000);

    it('should handle git:worktree:add failure and set session to ended', async () => {
      const keyRes = await gqlRequest(
        CREATE_KEY,
        { input: { name: `wt-fail-key-${Date.now()}`, type: 'local' } },
        authToken,
      );
      const keyBody = await keyRes.json();
      const freshRawKey = keyBody.data.createControllerKey.rawKey;

      const client = createClient();
      const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
      client.emit('register', { key: freshRawKey, hostname: 'wt-fail-host', version: '2.0.0' });
      const regData = await registered;
      const freshControllerId = regData.controllerId;
      const wsId = await createWorkspace(freshControllerId);

      const worktreeAdd = waitForEvent<{
        requestId: string;
      }>(client, 'git:worktree:add', 10000);

      const createPromise = gqlRequest(
        CREATE_SESSION_WITH_WORKTREE,
        {
          input: {
            controllerId: freshControllerId,
            acpServerType: 'opencode',
            workspaceId: wsId,
            enableWorktree: true,
            worktreeBranchSuffix: 'feat/fail',
          },
        },
        authToken,
      );

      const wtData = await worktreeAdd;

      client.emit('git:worktree:add:result', {
        requestId: wtData.requestId,
        success: false,
        error: 'Git worktree add failed',
      });

      const createRes = await createPromise;
      const createBody = await createRes.json();
      expect(createBody.errors).toBeDefined();
      expect(createBody.errors[0].message).toContain('WORKTREE_ADD_FAILED');

      client.disconnect();
    }, 30000);
  });
});

// Phase 9：默认 MCP / 前置 modeId·modelId / 云会话工具并入（GraphQL 契约与行为）
const MCP_SERVERS_QUERY = `
  query McpServers {
    mcpServers { id name transport source enabled }
  }
`;

const SET_MCP_ENABLED = `
  mutation SetMcpEnabled($id: ID!, $enabled: Boolean!) {
    setMcpServerEnabled(id: $id, enabled: $enabled) { id enabled }
  }
`;

const SET_CONTROLLER_DEFAULT_MCP = `
  mutation SetDefaultMcp($controllerId: ID!, $useAllEnabled: Boolean!, $serverIds: [ID!]) {
    setControllerDefaultMcp(
      controllerId: $controllerId
      useAllEnabled: $useAllEnabled
      serverIds: $serverIds
    ) {
      id
      defaultMcp { useAllEnabled serverIds }
    }
  }
`;

const CONTROLLER_DEFAULT_MCP_QUERY = `
  query ControllerDefaultMcp($id: ID!) {
    controller(id: $id) { id defaultMcp { useAllEnabled serverIds } }
  }
`;

const HAS_MONGO = Boolean(process.env.MONGODB_URI);

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db ?? null;
}

async function newFrontUser(): Promise<{ token: string; userId: string; username: string }> {
  return createFrontUser();
}

async function registerFreshController(
  token: string,
  hostname: string,
): Promise<{ client: ClientSocket; controllerId: string }> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `mcp-key-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, type: 'local' } },
    token,
  );
  const keyBody = await keyRes.json();
  const client = createClient();
  // 与真实 controller 一致：收到 acp:stop 立即 ack，避免 DELETE_SESSION 等待 ack 超时（N-18 实跑暴露）
  client.on('acp:stop', (data: { sessionId: string }) => {
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_delete' });
  });
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: keyBody.data.createControllerKey.rawKey,
    hostname,
    version: '2.0.0',
  });
  const reg = await registered;
  return { client, controllerId: reg.controllerId };
}

async function createWorkspaceFor(token: string, ctrlId: string): Promise<string> {
  const path = `/tmp/mcp-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId: ctrlId, path } },
    token,
  );
  const body = await res.json();
  expect(body.errors).toBeUndefined();
  return body.data.createWorkspace.id;
}

async function createSessionCapture(
  token: string,
  client: ClientSocket,
  input: Record<string, unknown>,
): Promise<{ sessionId: string; start: Record<string, any> }> {
  const startEvent = waitForEvent<Record<string, any>>(client, 'acp:start', 15000);
  const res = await gqlRequest(CREATE_SESSION, { input }, token);
  const body = await res.json();
  expect(body.errors).toBeUndefined();
  const sessionId = body.data.createSession.session.id as string;
  const start = await startEvent;
  client.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_${Date.now()}`,
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { sessionId, start };
}

async function listMcpServers(token: string): Promise<Array<Record<string, any>>> {
  const res = await gqlRequest(MCP_SERVERS_QUERY, undefined, token);
  const body = await res.json();
  expect(body.errors).toBeUndefined();
  return body.data.mcpServers as Array<Record<string, any>>;
}

/**
 * 恒装配平台服务（D13 适配口径）：会话公共路径无条件装配并去重，
 * `serverNames` 的实际集合 = 用户/默认 MCP ∪ 以下六个平台服务。
 */
const PLATFORM_MCP_SERVER_NAMES = [
  'agent-custom-tools',
  'agent-gateway-tools',
  'agent-knowledge-base-tools',
  'agent-session-preview-tools',
  'agent-valut-tools',
  'agent-workgroup-tools',
];

function expectAssembledServerNames(
  start: Record<string, any>,
  extras: string[] = [],
): void {
  expect([...(start.mcpEndpoint?.serverNames ?? [])].sort()).toEqual(
    [...PLATFORM_MCP_SERVER_NAMES, ...extras].sort(),
  );
}

describe('Session default MCP / mode·model / cloud tools (Phase 9)', () => {
  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  it('T-API-MCP1: 未传 mcpServerIds 时注入控制器默认（全部已启用）', async () => {
    const { token } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-default-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);

    // 读路径会幂等注册平台内置 agent-workflow-admin-tools
    const servers = await listMcpServers(token);
    const admin = servers.find((server) => server.name === 'agent-workflow-admin-tools');
    expect(admin).toBeTruthy();

    const { start } = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
    });
    expect(start.mcpEndpoint).toBeTruthy();
    expect(start.mcpEndpoint.serverNames).toContain('agent-workflow-admin-tools');
    // 知识库工具集（#495）同样恒装配
    expect(start.mcpEndpoint.serverNames).toContain('agent-knowledge-base-tools');
    // 平台内置云主机工具不由默认解析注入（仅云会话自动并入）
    expect(start.mcpEndpoint.serverNames).not.toContain('agent-cloud-host-tools');

    await gqlRequest(DELETE_SESSION, { id: start.sessionId }, token);
    client.disconnect();
  });

  it('T-API-MCP2: 显式空数组表示不注入任何 MCP', async () => {
    const { token } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-empty-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);
    await listMcpServers(token); // 确保存在可注入候选，验证「显式 []」优先于默认

    const { sessionId, start } = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
      mcpServerIds: [],
    });
    // 显式 [] 不注入任何「用户可选」MCP，但平台恒装配服务仍然存在
    expectAssembledServerNames(start);

    await gqlRequest(DELETE_SESSION, { id: sessionId }, token);
    client.disconnect();
  });

  it('T-API-MCP3: 显式 ID 仅注入所选服务', async () => {
    const { token } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-explicit-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);
    const admin = (await listMcpServers(token)).find(
      (server) => server.name === 'agent-workflow-admin-tools',
    );
    expect(admin).toBeTruthy();

    const { sessionId, start } = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
      mcpServerIds: [admin!.id],
    });
    expectAssembledServerNames(start, ['agent-workflow-admin-tools']);

    await gqlRequest(DELETE_SESSION, { id: sessionId }, token);
    client.disconnect();
  });

  it('T-API-MCP4: useAllEnabled=false 仅注入子集，停用服务被剔除', async () => {
    const { token } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-subset-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);
    const admin = (await listMcpServers(token)).find(
      (server) => server.name === 'agent-workflow-admin-tools',
    );
    expect(admin).toBeTruthy();

    const saved = await gqlRequest(
      SET_CONTROLLER_DEFAULT_MCP,
      { controllerId, useAllEnabled: false, serverIds: [admin!.id] },
      token,
    );
    expect((await saved.json()).data.setControllerDefaultMcp.defaultMcp).toEqual({
      useAllEnabled: false,
      serverIds: [admin!.id],
    });

    // 先验证子集命中
    const first = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
    });
    expectAssembledServerNames(first.start, ['agent-workflow-admin-tools']);
    await gqlRequest(DELETE_SESSION, { id: first.sessionId }, token);

    // 停用后默认解析剔除
    await gqlRequest(SET_MCP_ENABLED, { id: admin!.id, enabled: false }, token);
    const second = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
    });
    // 用户可选服务已全部剔除，但平台恒装配服务仍保留
    expectAssembledServerNames(second.start);

    const queried = await gqlRequest(CONTROLLER_DEFAULT_MCP_QUERY, { id: controllerId }, token);
    const queriedBody = await queried.json();
    expect(queriedBody.data.controller.defaultMcp.useAllEnabled).toBe(false);

    await gqlRequest(DELETE_SESSION, { id: second.sessionId }, token);
    await gqlRequest(SET_MCP_ENABLED, { id: admin!.id, enabled: true }, token);
    client.disconnect();
  });

  it('T-API-MCP5: modeId/modelId 透传到 acp:start', async () => {
    const { token } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-mode-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);

    const { sessionId, start } = await createSessionCapture(token, client, {
      controllerId,
      acpServerType: 'opencode',
      workspaceId,
      mcpServerIds: [],
      modeId: 'plan',
      modelId: 'anthropic/claude-sonnet',
    });
    expect(start.modeId).toBe('plan');
    expect(start.modelId).toBe('anthropic/claude-sonnet');

    await gqlRequest(DELETE_SESSION, { id: sessionId }, token);
    client.disconnect();
  });

  it.skipIf(!HAS_MONGO)('T-API-MCP6: 云会话自动并入 agent-cloud-host-tools', async () => {
    const db = (await mongoDb())!;
    const { token, userId } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'mcp-cloud-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);

    const hostId = new mongoose.Types.ObjectId();
    const now = new Date();
    try {
      await db.collection('controllers').updateOne(
        { _id: new mongoose.Types.ObjectId(controllerId) },
        { $set: { type: 'cloud' } },
      );
      await db.collection('cloudhosts').insertOne({
        _id: hostId,
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(userId),
        name: `mcp-cloud-${hostId.toString()}`,
        harnessTypes: ['OPENCODE'],
        status: 'RUNNING',
        controllerId: new mongoose.Types.ObjectId(controllerId),
        keyId: new mongoose.Types.ObjectId(),
        workspaceId: new mongoose.Types.ObjectId(workspaceId),
        resourceWorkspaceId: await personalGlobalWorkspaceId(db, userId),
        containerId: `container-${hostId.toString()}`,
        defaultSessionId: null,
        createDefaultSession: true,
        startedAt: now,
        readyAt: now,
        stoppedAt: null,
        failureReason: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const { sessionId, start } = await createSessionCapture(token, client, {
        controllerId,
        acpServerType: 'opencode',
        workspaceId,
        mcpServerIds: [],
      });
      expect(start.mcpEndpoint).toBeTruthy();
      expect(start.mcpEndpoint.serverNames).toContain('agent-cloud-host-tools');

      await gqlRequest(DELETE_SESSION, { id: sessionId }, token);
    } finally {
      await db.collection('sessions').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('cloudhosts').deleteOne({ _id: hostId });
      await db.collection('controllerworkspaces').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('controllers').deleteOne({
        _id: new mongoose.Types.ObjectId(controllerId),
      });
      client.disconnect();
    }
  });

  it.skipIf(!HAS_MONGO)('T-DS-API4: A-11 仅选 deepseek 的云电脑可建 deepseek_harness 会话，kimi_code 被拒', async () => {
    const db = (await mongoDb())!;
    const { token, userId } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'deepseek-cloud-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);

    const hostId = new mongoose.Types.ObjectId();
    const now = new Date();
    try {
      await db.collection('controllers').updateOne(
        { _id: new mongoose.Types.ObjectId(controllerId) },
        { $set: { type: 'cloud' } },
      );
      await db.collection('cloudhosts').insertOne({
        _id: hostId,
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(userId),
        name: `deepseek-cloud-${hostId.toString()}`,
        harnessTypes: ['DEEPSEEK_HARNESS'],
        status: 'RUNNING',
        controllerId: new mongoose.Types.ObjectId(controllerId),
        keyId: new mongoose.Types.ObjectId(),
        workspaceId: new mongoose.Types.ObjectId(workspaceId),
        resourceWorkspaceId: await personalGlobalWorkspaceId(db, userId),
        containerId: `container-${hostId.toString()}`,
        defaultSessionId: null,
        createDefaultSession: false,
        startedAt: now,
        readyAt: now,
        stoppedAt: null,
        failureReason: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const { sessionId } = await createSessionCapture(token, client, {
        controllerId,
        acpServerType: 'deepseek_harness',
        workspaceId,
        mcpServerIds: [],
      });
      await gqlRequest(DELETE_SESSION, { id: sessionId }, token);

      const rejected = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'kimi_code', workspaceId, mcpServerIds: [] } },
        token,
      );
      const rejectedBody = await rejected.json();
      expect(rejectedBody.errors?.[0].message).toBe('unsupported harness type: kimi_code');
    } finally {
      await db.collection('sessions').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('cloudhosts').deleteOne({ _id: hostId });
      await db.collection('controllerworkspaces').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('controllers').deleteOne({
        _id: new mongoose.Types.ObjectId(controllerId),
      });
      client.disconnect();
    }
  });

  // #498：创建时只选 OPENCODE，运行期补装 Kimi Code（cloud-controller 已把类型追加到
  // cloudcontainers 读模型）后，会话 A-11 门必须按「创建时选定 ∪ 运行期成功安装」放行。
  it.skipIf(!HAS_MONGO)('T-A11-API5: 运行期补装 harness 后可创建该类型会话（创建期快照不含）', async () => {
    const db = (await mongoDb())!;
    const { token, userId } = await newFrontUser();
    const { client, controllerId } = await registerFreshController(token, 'runtime-harness-cloud-host');
    const workspaceId = await createWorkspaceFor(token, controllerId);

    const hostId = new mongoose.Types.ObjectId();
    const containerId = new mongoose.Types.ObjectId();
    const now = new Date();
    const kimiHarness = await db.collection('cloudworkloads').findOne({ presetKey: 'harness-kimi-code' });
    try {
      await db.collection('controllers').updateOne(
        { _id: new mongoose.Types.ObjectId(controllerId) },
        { $set: { type: 'cloud' } },
      );
      // 创建云电脑时只勾选 OPENCODE → cloudhosts.harnessTypes 只记录创建期快照
      await db.collection('cloudhosts').insertOne({
        _id: hostId,
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(userId),
        name: `runtime-harness-${hostId.toString()}`,
        harnessTypes: ['OPENCODE'],
        status: 'RUNNING',
        controllerId: new mongoose.Types.ObjectId(controllerId),
        keyId: new mongoose.Types.ObjectId(),
        workspaceId: new mongoose.Types.ObjectId(workspaceId),
        resourceWorkspaceId: await personalGlobalWorkspaceId(db, userId),
        containerId: containerId.toString(),
        defaultSessionId: null,
        createDefaultSession: false,
        startedAt: now,
        readyAt: now,
        stoppedAt: null,
        failureReason: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      // 运行期补装 Kimi Code 成功：cloud-controller 对容器读模型 $addToSet harnessTypes
      await db.collection('cloudcontainers').insertOne({
        _id: containerId,
        name: `container-${containerId.toString()}`,
        namespace: 'zag-workers',
        status: 'online',
        purpose: 'harness',
        hostId: hostId.toString(),
        harnessTypes: ['opencode', 'kimi_code'],
        image: 'zero-tools/zag-worker:latest',
        installedWorkloads: kimiHarness
          ? [
              {
                workloadId: kimiHarness._id.toString(),
                name: kimiHarness.name,
                installedAt: now,
                source: 'user',
              },
            ]
          : [],
        createdAt: now,
        updatedAt: now,
      });

      // 修复前：创建期快照只有 OPENCODE → `unsupported harness type: kimi_code`
      const { sessionId } = await createSessionCapture(token, client, {
        controllerId,
        acpServerType: 'kimi_code',
        workspaceId,
        mcpServerIds: [],
      });
      await gqlRequest(DELETE_SESSION, { id: sessionId }, token);

      // A-11 门仍生效：既未创建期选定、也未运行期安装的类型被拒
      const rejected = await gqlRequest(
        CREATE_SESSION,
        { input: { controllerId, acpServerType: 'deepseek_harness', workspaceId, mcpServerIds: [] } },
        token,
      );
      const rejectedBody = await rejected.json();
      expect(rejectedBody.errors?.[0].message).toBe('unsupported harness type: deepseek_harness');
    } finally {
      await db.collection('sessions').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await db.collection('cloudhosts').deleteOne({ _id: hostId });
      await db.collection('controllerworkspaces').deleteMany({
        controllerId: new mongoose.Types.ObjectId(controllerId),
      });
      await db.collection('controllers').deleteOne({
        _id: new mongoose.Types.ObjectId(controllerId),
      });
      client.disconnect();
    }
  });
});
