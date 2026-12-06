import { describe, it, expect, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

/**
 * 历史导入回放终端（Issue #682 / D11）API 集成测试。
 * 依赖 Aspire agent-api/controller-api + MONGODB_URI。
 */

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;
const clients: ClientSocket[] = [];

function gql(query: string, variables: Record<string, unknown> | undefined, token: string) {
  return fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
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

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { rawKey key { id } }
  }
`;
const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id }
  }
`;
const IMPORT_SESSIONS = `
  mutation ImportHistorySessions($controllerId: ID!, $workspaceId: ID!, $sessionIds: [String!]!) {
    importHistorySessions(controllerId: $controllerId, workspaceId: $workspaceId, sessionIds: $sessionIds) {
      sessionId acpSessionId success error messageCount
    }
  }
`;
const SESSION_TERMINALS = `
  query SessionTerminals($sessionId: ID!) {
    sessionTerminals(sessionId: $sessionId) {
      terminalId command status cancelable output outputBytes outputTruncated
    }
  }
`;

afterAll(async () => {
  for (const client of clients) client.disconnect();
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
});

describe('历史回放终端落库（D11）', () => {
  it.skipIf(!MONGODB_URI)('load-session 回放 terminal_update/chunk 落 SessionTerminal 且 chunk 合并进快照', async () => {
    const user = await createFrontUser();
    const keyRes = await gql(
      CREATE_KEY,
      { input: { name: `hist-term-${Date.now()}`, type: 'local' } },
      user.token,
    );
    const keyBody = await keyRes.json();
    const rawKey = keyBody.data.createControllerKey.rawKey as string;

    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    clients.push(client);
    const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
    client.emit('register', { key: rawKey, hostname: 'history-terminal-host', version: '2.0.0' });
    const { controllerId } = await registered;

    const wsRes = await gql(
      CREATE_WORKSPACE,
      { input: { controllerId, path: `/tmp/history-terminal-${Date.now()}` } },
      user.token,
    );
    const wsBody = await wsRes.json();
    const workspaceId = wsBody.data.createWorkspace.id as string;

    client.on('acp:load-session', (data: {
      requestId: string;
      sessionId: string;
      platformSessionId?: string;
    }) => {
      const base = {
        requestId: data.requestId,
        platformSessionId: data.platformSessionId,
      };
      client.emit('acp:load-session:terminal-update', {
        ...base,
        terminal: {
          terminalId: 'term-hist',
          command: 'cat history.log',
          cwd: '/tmp',
          capabilities: { cancel: {} },
        },
      });
      client.emit('acp:load-session:terminal-output', {
        ...base,
        terminalId: 'term-hist',
        data: Buffer.from('hello ').toString('base64'),
      });
      client.emit('acp:load-session:terminal-output', {
        ...base,
        terminalId: 'term-hist',
        data: Buffer.from('world').toString('base64'),
      });
      // 不可信回放载荷：超长 terminalId / command / chunk 必须被 ingress 钳制或丢弃。
      client.emit('acp:load-session:terminal-update', {
        ...base,
        terminal: { terminalId: 'x'.repeat(201), command: 'rm -rf /' },
      });
      client.emit('acp:load-session:terminal-update', {
        ...base,
        terminal: { terminalId: 'term-long', command: 'c'.repeat(2500) },
      });
      client.emit('acp:load-session:terminal-output', {
        ...base,
        terminalId: 'term-hist',
        data: Buffer.alloc(300 * 1024, 0x61).toString('base64'),
      });
      client.emit('acp:load-session:terminal-update', {
        ...base,
        terminal: {
          terminalId: 'term-hist',
          exitStatus: { exitCode: 0, signal: null },
        },
      });
      client.emit('acp:load-session:result', {
        requestId: data.requestId,
        success: true,
        sessionId: data.sessionId,
        title: 'Imported History',
      });
      client.emit('acp:load-session:complete', { requestId: data.requestId });
    });

    const importRes = await gql(
      IMPORT_SESSIONS,
      { controllerId, workspaceId, sessionIds: ['hist-1'] },
      user.token,
    );
    const importBody = await importRes.json();
    expect(importBody.errors).toBeUndefined();
    expect(importBody.data.importHistorySessions[0]).toMatchObject({
      acpSessionId: 'hist-1',
      success: true,
    });
    const platformSessionId = importBody.data.importHistorySessions[0].sessionId as string;
    expect(platformSessionId).toBeTruthy();

    const queryRes = await gql(SESSION_TERMINALS, { sessionId: platformSessionId }, user.token);
    const queryBody = await queryRes.json();
    expect(queryBody.errors).toBeUndefined();
    const terminal = queryBody.data.sessionTerminals.find(
      (item: Record<string, unknown>) => item.terminalId === 'term-hist',
    );
    expect(terminal).toMatchObject({
      command: 'cat history.log',
      status: 'EXITED',
      cancelable: false,
      outputTruncated: false,
    });
    expect(Buffer.from(terminal.output, 'base64').toString()).toBe('hello world');

    // ingress 钳制：超长 command 截断到 2000；超长 terminalId / 300KiB chunk 不落库。
    const longTerminal = queryBody.data.sessionTerminals.find(
      (item: Record<string, unknown>) => item.terminalId === 'term-long',
    );
    expect(longTerminal).toBeTruthy();
    expect((longTerminal.command as string).length).toBe(2000);
    expect(queryBody.data.sessionTerminals.some(
      (item: Record<string, unknown>) => (item.terminalId as string).length > 200,
    )).toBe(false);
  }, 60000);
});
