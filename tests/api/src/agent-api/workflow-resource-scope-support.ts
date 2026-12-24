import { expect } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { agentApiBaseUrl, createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

/**
 * 工作流资源管控（Issue #829）API 集成测试底座（API-WFRS1~70）。
 *
 * 对齐 docs/engineering/plan/20261214-feat-workflow-resource-scope-api-spec.md §2.3：
 * fake controller 扩展 scope:* 命令/应答/能力上报、Git/PTY/ACP 事件记录；GraphQL/MCP relay；
 * MongoDB / Redis 事实源直读与受限直写夹具（仅历史行、控制器/作用域状态、会话终态、
 * 失败旧绑定与团队工作区成员产物等白名单变体）。
 */

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = agentApiBaseUrl();
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL;
export const HAS_MONGO = Boolean(MONGODB_URI);
export const HAS_REDIS = Boolean(REDIS_URL);
export const HOME_DIR = '/home/fake';

export const DEFAULT_CAPABILITIES = {
  supported: true,
  cgroupV2: true,
  dockerProxy: true,
  platform: 'linux',
};

export function assertRequiredEnv(): void {
  const missing: string[] = [];
  if (!process.env.API_URL) missing.push('API_URL');
  if (!process.env.CONTROLLER_API_URL) missing.push('CONTROLLER_API_URL');
  if (!process.env.INTERNAL_API_TOKEN) missing.push('INTERNAL_API_TOKEN');
  if (missing.length > 0) {
    throw new Error(
      `workflow-resource-scope API suite requires env: ${missing.join(', ')} ` +
        '(aspire start + aspire wait agent-api controller-api)',
    );
  }
}

// ---------------------------------------------------------------------------
// GraphQL
// ---------------------------------------------------------------------------

export interface GqlErrorItem {
  message: string;
  extensions?: { code?: string; details?: unknown };
}

export interface GqlRawResult<T = any> {
  data?: T;
  errors?: GqlErrorItem[];
}

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
}

export async function gqlRaw<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<GqlRawResult<T>> {
  const res = await gqlRequest(query, variables, token, extraHeaders);
  return (await res.json()) as GqlRawResult<T>;
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const body = await gqlRaw<T>(query, variables, token, extraHeaders);
  expect(body.errors, body.errors ? JSON.stringify(body.errors) : undefined).toBeUndefined();
  return body.data as T;
}

export async function gqlError(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<{ message: string; code?: string; messageAll: string; errors: GqlErrorItem[] }> {
  const body = await gqlRaw(query, variables, token, extraHeaders);
  const errors = body.errors ?? [];
  return {
    message: errors[0]?.message ?? '',
    code: errors[0]?.extensions?.code,
    messageAll: errors.map((e) => e.message).join('; '),
    errors,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs: number,
  label: string,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value as T;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timeout waiting for ${label}${lastError ? ` (last error: ${String(lastError)})` : ''}`,
  );
}

export async function createUser(): Promise<FrontUser> {
  return createFrontUser();
}

// ---------------------------------------------------------------------------
// Fake controller (controller-api Socket.IO)
// ---------------------------------------------------------------------------

export const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name type } rawKey }
  }
`;

export const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path name }
  }
`;

export const SET_WORKSPACE_DEFAULT_BRANCH = `
  mutation SetWorkspaceDefaultBranch($id: ID!, $defaultBranch: String!) {
    setWorkspaceDefaultBranch(id: $id, defaultBranch: $defaultBranch) { id defaultBranch }
  }
`;

export interface FakeScopeEvent {
  type: 'scope:init' | 'scope:release' | 'scope:reconcile';
  at: number;
  payload: Record<string, any>;
}

export interface FakeControllerOptions {
  type?: 'local' | 'cloud';
  capabilities?: unknown;
  omitCapabilities?: boolean;
  ptyAvailable?: boolean;
  isGitRepo?: boolean;
  homeDir?: string;
  workspaceIdHeader?: string;
  /** scope:init 延迟回执 */
  initDelayMs?: number;
  failInitCode?: string;
  ignoreScopeInit?: boolean;
  /** scope:release 行为 */
  failRelease?: boolean;
  failReleaseError?: string;
  failReleaseByControllerKey?: boolean | Record<string, boolean>;
  partialReleaseDetails?: Record<string, boolean | number>;
  ignoreScopeRelease?: boolean;
  releaseDelayMs?: number;
  releaseNotFound?: boolean;
  /** 重连/注册后自动上报 adopted 清单；'empty' = {scopes:[]} */
  emitAdoptedScopes?: 'empty' | Array<Record<string, unknown>>;
  /** 是否自动回执 acp:start / resume / fork / rebuild（默认 true） */
  autoAckAcp?: boolean;
  /** 自动回执 git:worktree:add 失败 */
  failWorktreeAdd?: boolean;
  failWorktreeRemove?: boolean;
  failFsRemove?: boolean;
}

export interface StartPayload {
  requestId: string;
  sessionId: string;
  serverType?: string;
  cwd?: string;
  resourceScopeId?: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
  [key: string]: any;
}

export interface FakeController {
  client: ClientSocket;
  controllerId: string;
  rawKey: string;
  tag: string;
  opts: FakeControllerOptions;
  starts: StartPayload[];
  resumes: Array<Record<string, any>>;
  forks: Array<Record<string, any>>;
  rebuilds: Array<Record<string, any>>;
  stops: Array<Record<string, any>>;
  scopeEvents: FakeScopeEvent[];
  scopeInitEvents: FakeScopeEvent[];
  scopeReleaseEvents: FakeScopeEvent[];
  scopeReconcileEvents: FakeScopeEvent[];
  /** 命令事件名时序（acp:start / acp:stop / scope:* / git:worktree:* / fs:remove-dir / pty:open） */
  events: string[];
  timeline: Array<{ event: string; at: number; payload?: any }>;
  ptyOpens: Array<Record<string, any>>;
  worktreeAdds: Array<Record<string, any>>;
  worktreeRemoves: Array<Record<string, any>>;
  fsRemoveDirs: Array<Record<string, any>>;
  worktrees: Array<{ repoPath: string; worktreePath: string; branch: string }>;
  flags: {
    failRelease: boolean;
    failReleaseError: string;
    ignoreScopeRelease: boolean;
    ignoreScopeInit: boolean;
    releaseNotFound: boolean;
    partialReleaseDetails?: Record<string, boolean | number>;
    failReleaseByControllerKey?: boolean | Record<string, boolean>;
    releaseDelayMs?: number;
    failWorktreeAdd: boolean;
    failWorktreeRemove: boolean;
    failFsRemove: boolean;
  };
  mcpCalls: Array<{ serverName: string; toolName: string; args: Record<string, unknown> }>;
  heartbeat?: ReturnType<typeof setInterval> | null;
  disconnect(): void;
  stop(): void;
  reconnect(opts?: { adoptedScopes?: 'empty' | Array<Record<string, unknown>> }): Promise<void>;
  emitAdopted(scopes?: 'empty' | Array<Record<string, unknown>>): void;
  emitPromptStart(sessionId: string): void;
  emitPromptComplete(sessionId: string, stopReason?: string): void;
  sessionToken(sessionId: string): string;
}

export function createSocketClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

export function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 15_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function expandTilde(value: string, homeDir: string): string {
  return value.startsWith('~/') ? `${homeDir}/${value.slice(2)}` : value;
}

let fakeSeq = 0;

function waitForRegistered(client: ClientSocket, rawKey: string, fake: FakeController, tag: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`register timeout for ${tag}`)), 20_000);
    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve(data.controllerId);
    });
    client.once('error', (err: any) => {
      clearTimeout(timer);
      reject(new Error(`register error for ${tag}: ${JSON.stringify(err)}`));
    });
    const payload: Record<string, unknown> = {
      key: rawKey,
      hostname: `wfrs-${tag}-${++fakeSeq}-host`,
      version: '2.30.0',
      homeDir: fake.opts.homeDir ?? HOME_DIR,
      platform: 'linux',
      ptyAvailable: fake.opts.ptyAvailable !== false,
    };
    if (!fake.opts.omitCapabilities) {
      payload.resourceScopeCapabilities =
        fake.opts.capabilities === undefined ? DEFAULT_CAPABILITIES : fake.opts.capabilities;
    }
    client.emit('register', payload);
  });
}

function attachFakeHandlers(fake: FakeController, client: ClientSocket): void {
  const recordTimeline = (event: string, payload?: any) => {
    fake.events.push(event);
    fake.timeline.push({ event, at: Date.now(), ...(payload !== undefined ? { payload } : {}) });
  };

  if (fake.heartbeat) clearInterval(fake.heartbeat);
  fake.heartbeat = setInterval(() => {
    if (fake.client?.connected) fake.client.emit('heartbeat');
  }, 30_000);

  client.on('acp:check', (data: { requestId: string }) => {
    client.emit('acp:check:result', {
      requestId: data.requestId,
      servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
    });
  });
  client.on('git:check', (data: { requestId: string }) => {
    client.emit('git:check:result', {
      requestId: data.requestId,
      success: true,
      isGitRepo: fake.opts.isGitRepo === true,
      ...(fake.opts.isGitRepo
        ? { currentBranch: 'main', branches: ['main'], defaultBranch: 'main' }
        : {}),
    });
  });
  client.on('git:worktree:list', (data: { requestId: string }) => {
    client.emit('git:worktree:list:result', {
      requestId: data.requestId,
      success: true,
      worktrees: fake.worktrees,
    });
  });
  client.on('git:worktree:add', (data: Record<string, any>) => {
    fake.worktreeAdds.push(data);
    recordTimeline('git:worktree:add', data);
    if (fake.flags.failWorktreeAdd) {
      client.emit('git:worktree:add:result', {
        requestId: data.requestId,
        success: false,
        error: 'git worktree add failed',
      });
      return;
    }
    const homeDir = fake.opts.homeDir ?? HOME_DIR;
    const worktreePath = expandTilde(String(data.worktreePath ?? ''), homeDir);
    const entry = {
      repoPath: String(data.repoPath ?? ''),
      worktreePath,
      branch: String(data.branch ?? ''),
    };
    fake.worktrees.push(entry);
    client.emit('git:worktree:add:result', {
      requestId: data.requestId,
      success: true,
      worktreePath,
      branch: data.branch,
    });
  });
  client.on('git:worktree:remove', (data: Record<string, any>) => {
    fake.worktreeRemoves.push(data);
    recordTimeline('git:worktree:remove', data);
    client.emit('git:worktree:remove:result', {
      requestId: data.requestId,
      success: !fake.flags.failWorktreeRemove,
      ...(fake.flags.failWorktreeRemove ? { error: 'git worktree remove failed' } : {}),
    });
  });
  client.on('fs:remove-dir', (data: Record<string, any>) => {
    fake.fsRemoveDirs.push(data);
    recordTimeline('fs:remove-dir', data);
    client.emit('fs:remove-dir:result', {
      requestId: data.requestId,
      success: !fake.flags.failFsRemove,
      ...(fake.flags.failFsRemove ? { error: 'permission denied' } : {}),
    });
  });
  client.on('acp:start', (data: StartPayload) => {
    fake.starts.push(data);
    recordTimeline('acp:start', data);
    if (fake.opts.autoAckAcp === false) return;
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_${fake.tag}_${data.sessionId}`,
      modes: [],
      configOptions: [],
      capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.30.0' } },
    });
  });
  client.on('acp:resume', (data: Record<string, any>) => {
    fake.resumes.push(data);
    recordTimeline('acp:resume', data);
    if (fake.opts.autoAckAcp === false) return;
    client.emit('acp:resume:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      modes: [],
      configOptions: [],
    });
  });
  client.on('acp:fork', (data: Record<string, any>) => {
    fake.forks.push(data);
    recordTimeline('acp:fork', data);
    if (fake.opts.autoAckAcp === false) return;
    client.emit('acp:fork:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_fork_${data.sessionId}`,
      modes: [],
      configOptions: [],
    });
  });
  client.on('acp:rebuild', (data: Record<string, any>) => {
    fake.rebuilds.push(data);
    recordTimeline('acp:rebuild', data);
    if (fake.opts.autoAckAcp === false) return;
    client.emit('acp:rebuild:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      acpSessionId: `ext_rebuild_${data.sessionId}`,
    });
  });
  client.on('acp:stop', (data: Record<string, any>) => {
    fake.stops.push(data);
    recordTimeline('acp:stop', data);
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: data.reason ?? 'user_close' });
  });
  client.on('acp:message', (data: Record<string, any>) => {
    recordTimeline('acp:message', data);
  });
  client.on('pty:open', (data: Record<string, any>) => {
    fake.ptyOpens.push(data);
    recordTimeline('pty:open', data);
    client.emit('pty:started', {
      ptyId: data.ptyId,
      shell: '/bin/bash',
      cwd: data.cwd,
      cols: data.cols,
      rows: data.rows,
    });
  });
  client.on('pty:data', (data: Record<string, any>) => {
    client.emit('pty:data', data);
  });
  client.on('pty:close', (data: Record<string, any>) => {
    client.emit('pty:exit', { ptyId: data.ptyId, exitCode: 0, signal: null });
  });
  client.on('git:checkpoint:preview', (data: Record<string, any>) => {
    client.emit('git:checkpoint:preview:result', {
      requestId: data.requestId,
      success: true,
      files: [],
      modifiedCount: 0,
      addedCount: 0,
      deletedCount: 0,
      partial: false,
      skippedPaths: [],
      headAdvanced: false,
      commitsSince: 0,
    });
  });
  client.on('git:checkpoint:revert', (data: Record<string, any>) => {
    client.emit('git:checkpoint:revert:result', {
      requestId: data.requestId,
      success: true,
      revertedFileCount: 0,
      ...(data.skipPreRevert === true
        ? {}
        : {
            preRevert: {
              turnSeq: 999,
              commitSha: 'pre-commit',
              treeSha: 'pre-tree',
              baseHeadSha: 'base',
              changedFilesCount: 0,
              partial: false,
            },
          }),
    });
  });
  client.on('git:checkpoint:prune', (data: Record<string, any>) => {
    client.emit('git:checkpoint:prune:result', {
      requestId: data.requestId,
      success: true,
      prunedCount: 0,
    });
  });

  client.on('scope:init', (data: Record<string, any>) => {
    const ev: FakeScopeEvent = { type: 'scope:init', at: Date.now(), payload: data };
    fake.scopeEvents.push(ev);
    fake.scopeInitEvents.push(ev);
    recordTimeline('scope:init', data);
    if (fake.flags.ignoreScopeInit) return;
    const respond = () => {
      if (fake.opts.failInitCode) {
        client.emit('scope:init:result', {
          requestId: data.requestId,
          scopeId: data.scopeId,
          success: false,
          error: fake.opts.failInitCode,
        });
        return;
      }
      client.emit('scope:init:result', {
        requestId: data.requestId,
        scopeId: data.scopeId,
        success: true,
        runtime: {
          cgroupV2: true,
          dockerProxy: true,
          tmpPath: `/home/fake/.zag/workflow-scopes/${data.scopeId}/tmp`,
          proxySocket: `/home/fake/.zag/workflow-scopes/${data.scopeId}/docker.sock`,
        },
      });
    };
    if (fake.opts.initDelayMs && fake.opts.initDelayMs > 0) {
      setTimeout(respond, fake.opts.initDelayMs);
    } else {
      respond();
    }
  });

  client.on('scope:release', (data: Record<string, any>) => {
    const ev: FakeScopeEvent = { type: 'scope:release', at: Date.now(), payload: data };
    fake.scopeEvents.push(ev);
    fake.scopeReleaseEvents.push(ev);
    recordTimeline('scope:release', data);
    if (fake.flags.ignoreScopeRelease) return;
    const respondRelease = () => {
      const dynamicFailByKey =
        typeof fake.flags.failReleaseByControllerKey === 'boolean'
          ? fake.flags.failReleaseByControllerKey
          : Boolean(fake.flags.failReleaseByControllerKey?.[fake.controllerId]);
      const shouldFail = fake.flags.failRelease || dynamicFailByKey;
      if (fake.flags.releaseNotFound) {
        client.emit('scope:release:result', {
          requestId: data.requestId,
          scopeId: data.scopeId,
          success: false,
          error: 'SCOPE_NOT_FOUND',
        });
        return;
      }
      if (shouldFail) {
        client.emit('scope:release:result', {
          requestId: data.requestId,
          scopeId: data.scopeId,
          success: false,
          error: fake.flags.failReleaseError || 'SCOPE_RELEASE_FAILED',
          ...(fake.flags.partialReleaseDetails ? { details: fake.flags.partialReleaseDetails } : {}),
        });
        return;
      }
      client.emit('scope:release:result', {
        requestId: data.requestId,
        scopeId: data.scopeId,
        success: true,
        details: {
          cgroupKilled: true,
          containersRemoved: 0,
          networksRemoved: 0,
          volumesRemoved: 0,
          proxyStopped: true,
          tmpRemoved: true,
        },
      });
    };
    if (fake.flags.releaseDelayMs && fake.flags.releaseDelayMs > 0) {
      setTimeout(respondRelease, fake.flags.releaseDelayMs);
    } else {
      respondRelease();
    }
  });

  client.on('scope:reconcile', (data: Record<string, any>) => {
    const ev: FakeScopeEvent = { type: 'scope:reconcile', at: Date.now(), payload: data };
    fake.scopeEvents.push(ev);
    fake.scopeReconcileEvents.push(ev);
    recordTimeline('scope:reconcile', data);
    client.emit('scope:reconcile:result', {
      requestId: data.requestId,
      scopes: (data.desired ?? []).map((entry: any) => ({
        scopeId: entry.scopeId,
        generation: entry.generation,
        active: entry.action === 'KEEP',
        released: entry.action === 'RELEASE',
      })),
    });
  });
}

export async function registerFakeController(
  token: string,
  tag: string,
  opts: FakeControllerOptions = {},
): Promise<FakeController> {
  const type = opts.type ?? 'local';
  const keyHeaders = opts.workspaceIdHeader
    ? { 'x-workspace-id': opts.workspaceIdHeader }
    : undefined;
  const keyData = await gql<{ createControllerKey: { rawKey: string; key: { id: string } } }>(
    CREATE_KEY,
    { input: { name: `wfrs-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type } },
    token,
    keyHeaders,
  );
  const rawKey = keyData.createControllerKey.rawKey;

  const fake: FakeController = {
    client: undefined as unknown as ClientSocket,
    controllerId: '',
    rawKey,
    tag,
    opts,
    starts: [],
    resumes: [],
    forks: [],
    rebuilds: [],
    stops: [],
    scopeEvents: [],
    scopeInitEvents: [],
    scopeReleaseEvents: [],
    scopeReconcileEvents: [],
    events: [],
    timeline: [],
    ptyOpens: [],
    worktreeAdds: [],
    worktreeRemoves: [],
    fsRemoveDirs: [],
    worktrees: [],
    mcpCalls: [],
    flags: {
      failRelease: opts.failRelease === true,
      failReleaseError: opts.failReleaseError ?? 'SCOPE_RELEASE_FAILED',
      ignoreScopeRelease: opts.ignoreScopeRelease === true,
      ignoreScopeInit: opts.ignoreScopeInit === true,
      releaseNotFound: opts.releaseNotFound === true,
      partialReleaseDetails: opts.partialReleaseDetails,
      failReleaseByControllerKey: opts.failReleaseByControllerKey,
      releaseDelayMs: opts.releaseDelayMs,
      failWorktreeAdd: opts.failWorktreeAdd === true,
      failWorktreeRemove: opts.failWorktreeRemove === true,
      failFsRemove: opts.failFsRemove === true,
    },
    disconnect() {
      if (fake.heartbeat) {
        clearInterval(fake.heartbeat);
        fake.heartbeat = null;
      }
      fake.client?.disconnect();
    },
    stop() {
      fake.disconnect();
    },
    async reconnect(reconnectOpts = {}) {
      const client = createSocketClient();
      fake.client = client;
      attachFakeHandlers(fake, client);
      await waitForRegistered(client, fake.rawKey, fake, tag);
      const adopted =
        reconnectOpts.adoptedScopes !== undefined
          ? reconnectOpts.adoptedScopes
          : opts.emitAdoptedScopes;
      if (adopted !== undefined) fake.emitAdopted(adopted);
    },
    emitAdopted(scopes = 'empty') {
      const payload = scopes === 'empty' ? { scopes: [] } : { scopes };
      fake.client.emit('scope:adopted', payload);
    },
    emitPromptStart(sessionId: string) {
      fake.client.emit('acp:prompt:start', { sessionId });
    },
    emitPromptComplete(sessionId: string, stopReason = 'end_turn') {
      fake.client.emit('acp:prompt:complete', { sessionId, stopReason });
    },
    sessionToken(sessionId: string) {
      const found = [...fake.starts].reverse().find((entry) => entry.sessionId === sessionId);
      expect(found?.mcpEndpoint?.token, `no mcp token for session ${sessionId}`).toBeTruthy();
      return found!.mcpEndpoint!.token;
    },
  };

  const client = createSocketClient();
  fake.client = client;
  attachFakeHandlers(fake, client);
  fake.controllerId = await waitForRegistered(client, rawKey, fake, tag);
  if (opts.emitAdoptedScopes !== undefined) fake.emitAdopted(opts.emitAdoptedScopes);
  return fake;
}

export async function createWorkspace(
  token: string,
  controllerId: string,
  opts: { path?: string; git?: boolean; workspaceIdHeader?: string } = {},
): Promise<string> {
  const path =
    opts.path ?? `/home/fake/ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const headers = opts.workspaceIdHeader ? { 'x-workspace-id': opts.workspaceIdHeader } : undefined;
  const data = await gql<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    { input: { controllerId, path } },
    token,
    headers,
  );
  const workspaceId = data.createWorkspace.id;
  if (opts.git) {
    await gql(SET_WORKSPACE_DEFAULT_BRANCH, { id: workspaceId, defaultBranch: 'main' }, token, headers);
  }
  return workspaceId;
}

export async function seedCloudHost(
  user: FrontUser,
  controllerId: string,
  controllerWorkspaceId?: string,
): Promise<string> {
  const db = await getDb();
  const globalWorkspaceId = await personalGlobalWorkspaceId(db, user.userId);
  const now = new Date();
  const hostId = new mongoose.Types.ObjectId();
  await db.collection('cloudhosts').insertOne({
    _id: hostId,
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId: new mongoose.Types.ObjectId(user.tenantId),
    name: `cloud-${hostId.toString().slice(-6)}`,
    harnessKeys: ['opencode'],
    harnessTypes: ['OPENCODE'],
    status: 'RUNNING',
    controllerId: new mongoose.Types.ObjectId(controllerId),
    keyId: new mongoose.Types.ObjectId(),
    workspaceId: controllerWorkspaceId ? new mongoose.Types.ObjectId(controllerWorkspaceId) : null,
    resourceWorkspaceId: globalWorkspaceId,
    containerId: null,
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
  return hostId.toString();
}

// ---------------------------------------------------------------------------
// GraphQL operations (workflow / workgroup / scope / controller / session / gateway)
// ---------------------------------------------------------------------------

export const SCOPE_FIELDS = `
  id rootKind rootId rootName controllerId isolationMode status
  degradeReason releaseError activeSessionCount
  children { kind id name }
  gateways { id controllerId name port status createdAt endpoint resourceScopeId }
  staleBindings { controllerId controllerName status error recordedAt }
  canRelease canRetryRelease resourceUnreleased
  runtime { cgroupV2 dockerProxy }
  releasedAt createdAt updatedAt
`;

export const WORKFLOW_FIELDS = `
  id name controllerId workingDirectoryId workspaceId resourceWorkspaceId
  resourceScope { ${SCOPE_FIELDS} }
  resourceScopeRelation isolationMode resourceUnreleased
  currentNodeNames lastNodeName lastNodeStatus archived
  workflowWorktreePath workflowWorktreeBranch unavailableReason
  continuationHistory { fromControllerId fromWorkspaceId toControllerId toWorkspaceId at }
  nodes {
    id nodeKey type name status stage sessionId requiresWorktree
    prompts artifactTitles
    startedAt reworkedAt reworkCount retryCount nextRetryAt
    rejectInfo { reason fromNodeId at }
    failInfo { reason source at }
    agentConfig { acpServerType modeId modelId initNewWorktree }
  }
`;

export const WORKGROUP_FIELDS = `
  id name status controllerId workspaceId goal worktreeMode initNewWorktree
  resourceScope { ${SCOPE_FIELDS} }
  resourceScopeRelation isolationMode resourceUnreleased
  worktreePath worktreeBranch worktreeCleanupState worktreeCleanupError
  worktreeCleanupAttemptedAt worktreeRemovedAt createdAt unreadForHuman
  members {
    id slug kind subject state sessionId failReason createdAt destroyedAt
    worktreeMode worktreeScope worktreePath worktreeBranch
  }
  messages { id slug subject description sender receivers unreadForHuman delivery createdAt }
`;

export const INSTANTIATE_WORKFLOW = `
  mutation InstantiateWorkflow($input: InstantiateWorkflowInput!) {
    instantiateWorkflow(input: $input) { ${WORKFLOW_FIELDS} }
  }
`;

export const WORKFLOW_INSTANCE_QUERY = `
  query WorkflowInstance($id: ID!) {
    workflowInstance(id: $id) { ${WORKFLOW_FIELDS} }
  }
`;

export const WORKFLOW_INSTANCES_QUERY = `
  query WorkflowInstances($workspaceId: ID, $archived: Boolean, $first: Int, $after: String) {
    workflowInstances(workspaceId: $workspaceId, archived: $archived, first: $first, after: $after) {
      items { id name resourceScopeRelation isolationMode resourceUnreleased archived controllerId workspaceId }
      nextCursor hasNextPage
    }
  }
`;

export const WORKFLOW_INSTANCE_FULL_LIST_QUERY = `
  query WorkflowInstancesFull($workspaceId: ID, $first: Int) {
    workflowInstances(workspaceId: $workspaceId, first: $first) {
      items { ${WORKFLOW_FIELDS} }
      nextCursor hasNextPage
    }
  }
`;

export const HOME_WORKFLOW_INSTANCES_QUERY = `
  query HomeWorkflowInstances {
    homeOverview {
      workflowInstances { id name resourceScopeRelation isolationMode resourceUnreleased archived controllerId workspaceId }
    }
  }
`;

export const COMPLETE_HUMAN_NODE = `
  mutation CompleteHumanNode($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id nodeKey name status
    }
  }
`;

export const FAIL_NODE = `
  mutation FailNode($instanceId: ID!, $nodeId: ID!, $reason: String) {
    failNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id nodeKey name status retryCount nextRetryAt failInfo { reason source at }
    }
  }
`;

export const RESTART_NODE = `
  mutation RestartNode($instanceId: ID!, $nodeId: ID!, $agentConfig: AgentNodeConfigInput) {
    restartNode(instanceId: $instanceId, nodeId: $nodeId, agentConfig: $agentConfig) {
      id nodeKey name status sessionId queuedAt queuePosition failInfo { reason source }
    }
  }
`;

export const REJECT_NODE = `
  mutation RejectNode($instanceId: ID!, $nodeId: ID!, $reason: String!) {
    rejectNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id nodeKey name status rejectInfo { reason fromNodeId at }
    }
  }
`;

export const DELETE_WORKFLOW_INSTANCE = `
  mutation DeleteWorkflowInstance($id: ID!) { deleteWorkflowInstance(id: $id) }
`;

export const ARCHIVE_WORKFLOW_INSTANCE = `
  mutation ArchiveWorkflowInstance($id: ID!, $archived: Boolean!) {
    archiveWorkflowInstance(id: $id, archived: $archived)
  }
`;

export const RENAME_WORKFLOW_INSTANCE = `
  mutation RenameWorkflowInstance($id: ID!, $name: String!) {
    renameWorkflowInstance(id: $id, name: $name) {
      id name resourceScope { ${SCOPE_FIELDS} } resourceScopeRelation isolationMode resourceUnreleased
    }
  }
`;

export const CONTINUE_WORKFLOW_INSTANCE = `
  mutation ContinueWorkflowInstance($id: ID!, $input: ContinueWorkflowInstanceInput!) {
    continueWorkflowInstance(id: $id, input: $input) {
      id controllerId workspaceId unavailableReason
      resourceScope { ${SCOPE_FIELDS} }
      resourceScopeRelation isolationMode resourceUnreleased
      continuationHistory { fromControllerId fromWorkspaceId toControllerId toWorkspaceId at }
      nodes { id nodeKey type status sessionId failInfo { reason source } agentConfig { acpServerType modeId modelId initNewWorktree } }
    }
  }
`;

export const CREATE_WORKGROUP = `
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) { ${WORKGROUP_FIELDS} }
  }
`;

export const WORKGROUP_QUERY = `
  query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_FIELDS} } }
`;

export const WORKGROUP_SUMMARIES_QUERY = `
  query WorkgroupSummaries($archived: Boolean) {
    workgroupSummaries(archived: $archived) {
      id name status createdAt unreadForHuman memberCount resourceUnreleased
    }
  }
`;

export const ARCHIVE_WORKGROUP = `
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) {
      id name status worktreeCleanupState worktreeCleanupError
      resourceScope { ${SCOPE_FIELDS} } resourceScopeRelation isolationMode resourceUnreleased
    }
  }
`;

export const DELETE_WORKGROUP = `
  mutation DeleteWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    deleteWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees)
  }
`;

export const RELEASE_SCOPE = `
  mutation ReleaseResourceScope($rootKind: ResourceScopeRootKind!, $rootId: ID!) {
    releaseResourceScope(rootKind: $rootKind, rootId: $rootId) { ${SCOPE_FIELDS} }
  }
`;

export const RETRY_RELEASE_SCOPE = `
  mutation RetryReleaseResourceScope($rootKind: ResourceScopeRootKind!, $rootId: ID!) {
    retryReleaseResourceScope(rootKind: $rootKind, rootId: $rootId) { ${SCOPE_FIELDS} }
  }
`;

export const CONTROLLERS_QUERY = `
  query Controllers {
    controllers {
      id name hostname type status ptyAvailable
      resourceScopeCapabilities { supported cgroupV2 dockerProxy platform }
    }
  }
`;

export const CONTROLLER_QUERY = `
  query Controller($id: ID!) {
    controller(id: $id) {
      id name hostname type status ptyAvailable
      resourceScopeCapabilities { supported cgroupV2 dockerProxy platform }
    }
  }
`;

export const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status title acpServerType cwd } }
  }
`;

export const SESSION_QUERY = `
  query Session($id: ID!) { session(id: $id) { id status title acpServerType cwd ptyAvailable } }
`;

export const CLOSE_SESSION = `
  mutation CloseSession($id: ID!) { closeSession(id: $id) }
`;

export const CREATE_PTY_TOKEN = `
  mutation CreateSessionPtyToken($sessionId: ID!) {
    createSessionPtyToken(sessionId: $sessionId) {
      token endpoint ptyId sessionId controllerId cwd expiresAt
    }
  }
`;

export const CREATE_GATEWAY = `
  mutation CreateGateway($controllerId: ID!, $name: String!, $port: Int!) {
    createGateway(controllerId: $controllerId, name: $name, port: $port) {
      id controllerId name port status createdAt endpoint resourceScopeId
    }
  }
`;

export const GATEWAYS_QUERY = `
  query Gateways($controllerId: ID!) {
    gateways(controllerId: $controllerId) {
      gateways { id controllerId name port status createdAt endpoint resourceScopeId }
      total limit
    }
  }
`;

export function simpleWorkflowNodes(options: { requiresWorktree?: boolean; extraAi?: boolean } = {}): any[] {
  const nodes: any[] = [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'exec',
      type: 'AI',
      name: 'AI执行',
      stage: '阶段一',
      prompts: ['阅读上游产物并完成执行'],
      artifactTitles: ['执行结果'],
      dependsOn: ['input'],
      requiresWorktree: options.requiresWorktree === true,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: options.requiresWorktree === true },
    },
  ];
  if (options.extraAi) {
    nodes.push({
      nodeKey: 'second',
      type: 'AI',
      name: '第二AI',
      stage: '阶段二',
      prompts: ['完成第二阶段'],
      artifactTitles: ['第二结果'],
      dependsOn: ['exec'],
      requiresWorktree: false,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    });
  }
  return nodes;
}

export function workflowInstantiateInput(params: {
  controllerId: string;
  workspaceId: string;
  name?: string;
  nodes?: any[];
  isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  createWorkflowWorktree?: boolean;
}): Record<string, unknown> {
  return {
    source: 'BLANK',
    controllerId: params.controllerId,
    workspaceId: params.workspaceId,
    name: params.name ?? `wfrs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    nodes: params.nodes ?? simpleWorkflowNodes(),
    createWorkflowWorktree: params.createWorkflowWorktree === true,
    ...(params.isolationMode !== undefined ? { isolationMode: params.isolationMode } : {}),
  };
}

export async function instantiateWorkflow(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ instantiateWorkflow: any }>(
    INSTANTIATE_WORKFLOW,
    { input },
    token,
    headers,
  );
  return data.instantiateWorkflow;
}

export async function queryWorkflowInstance(token: string, id: string): Promise<any | null> {
  const data = await gql<{ workflowInstance: any | null }>(WORKFLOW_INSTANCE_QUERY, { id }, token);
  return data.workflowInstance;
}

export async function listWorkflowInstances(
  token: string,
  variables: Record<string, unknown> = {},
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ workflowInstances: any }>(
    WORKFLOW_INSTANCES_QUERY,
    variables,
    token,
    headers,
  );
  return data.workflowInstances;
}

export async function homeWorkflowInstances(token: string): Promise<any[]> {
  const data = await gql<{ homeOverview: { workflowInstances: any[] } }>(
    HOME_WORKFLOW_INSTANCES_QUERY,
    undefined,
    token,
  );
  return data.homeOverview.workflowInstances;
}

export async function deleteWorkflowInstance(token: string, id: string): Promise<boolean> {
  const data = await gql<{ deleteWorkflowInstance: boolean }>(
    DELETE_WORKFLOW_INSTANCE,
    { id },
    token,
  );
  return data.deleteWorkflowInstance;
}

export async function archiveWorkflowInstance(
  token: string,
  id: string,
  archived: boolean,
): Promise<boolean> {
  const data = await gql<{ archiveWorkflowInstance: boolean }>(
    ARCHIVE_WORKFLOW_INSTANCE,
    { id, archived },
    token,
  );
  return data.archiveWorkflowInstance;
}

export async function renameWorkflowInstance(token: string, id: string, name: string): Promise<any> {
  const data = await gql<{ renameWorkflowInstance: any }>(
    RENAME_WORKFLOW_INSTANCE,
    { id, name },
    token,
  );
  return data.renameWorkflowInstance;
}

export async function continueWorkflowInstance(
  token: string,
  id: string,
  input: Record<string, unknown>,
): Promise<any> {
  const data = await gql<{ continueWorkflowInstance: any }>(
    CONTINUE_WORKFLOW_INSTANCE,
    { id, input },
    token,
  );
  return data.continueWorkflowInstance;
}

export async function completeHumanNode(
  token: string,
  instanceId: string,
  nodeId: string,
  input?: string,
): Promise<any> {
  const data = await gql<{ completeHumanNode: any }>(
    COMPLETE_HUMAN_NODE,
    { instanceId, nodeId, input: input ?? '已提交' },
    token,
  );
  return data.completeHumanNode;
}

export async function failNode(
  token: string,
  instanceId: string,
  nodeId: string,
  reason?: string,
): Promise<any> {
  const data = await gql<{ failNode: any }>(
    FAIL_NODE,
    { instanceId, nodeId, reason: reason ?? '人工失败' },
    token,
  );
  return data.failNode;
}

export async function restartNode(
  token: string,
  instanceId: string,
  nodeId: string,
  agentConfig?: Record<string, unknown>,
): Promise<any> {
  const data = await gql<{ restartNode: any }>(
    RESTART_NODE,
    { instanceId, nodeId, ...(agentConfig ? { agentConfig } : {}) },
    token,
  );
  return data.restartNode;
}

export async function rejectNode(
  token: string,
  instanceId: string,
  nodeId: string,
  reason: string,
): Promise<any> {
  const data = await gql<{ rejectNode: any }>(
    REJECT_NODE,
    { instanceId, nodeId, reason },
    token,
  );
  return data.rejectNode;
}

export async function createWorkgroup(
  token: string,
  params: {
    controllerId: string;
    controllerWorkspaceId: string;
    name?: string;
    goal?: string;
    acpServerType?: string;
    worktreeMode?: string;
    initNewWorktree?: boolean;
    isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
    modeId?: string;
    modelId?: string;
  },
  headers?: Record<string, string>,
): Promise<any> {
  const input: Record<string, unknown> = {
    name: params.name ?? `wgrs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    goal: params.goal ?? '实现工作流资源管控测试目标',
    controllerId: params.controllerId,
    acpServerType: params.acpServerType ?? 'opencode',
    controllerWorkspaceId: params.controllerWorkspaceId,
    worktreeMode: params.worktreeMode ?? 'NONE',
  };
  if (params.initNewWorktree !== undefined) input.initNewWorktree = params.initNewWorktree;
  if (params.isolationMode !== undefined) input.isolationMode = params.isolationMode;
  if (params.modeId !== undefined) input.modeId = params.modeId;
  if (params.modelId !== undefined) input.modelId = params.modelId;
  const data = await gql<{ createWorkgroup: any }>(
    CREATE_WORKGROUP,
    { input },
    token,
    headers,
  );
  return data.createWorkgroup;
}

export async function queryWorkgroup(token: string, id: string): Promise<any | null> {
  const data = await gql<{ workgroup: any | null }>(WORKGROUP_QUERY, { id }, token);
  return data.workgroup;
}

export async function queryWorkgroupSummaries(
  token: string,
  archived?: boolean,
): Promise<any[]> {
  const data = await gql<{ workgroupSummaries: any[] }>(
    WORKGROUP_SUMMARIES_QUERY,
    archived === undefined ? {} : { archived },
    token,
  );
  return data.workgroupSummaries;
}

export async function archiveWorkgroup(
  token: string,
  id: string,
  destroyWorktrees = false,
): Promise<any> {
  const data = await gql<{ archiveWorkgroup: any }>(
    ARCHIVE_WORKGROUP,
    { id, destroyWorktrees },
    token,
  );
  return data.archiveWorkgroup;
}

export async function deleteWorkgroup(
  token: string,
  id: string,
  destroyWorktrees = true,
): Promise<boolean> {
  const data = await gql<{ deleteWorkgroup: boolean }>(
    DELETE_WORKGROUP,
    { id, destroyWorktrees },
    token,
  );
  return data.deleteWorkgroup;
}

export async function releaseResourceScope(
  token: string,
  rootKind: 'WORKFLOW' | 'WORKGROUP',
  rootId: string,
): Promise<any> {
  const data = await gql<{ releaseResourceScope: any }>(
    RELEASE_SCOPE,
    { rootKind, rootId },
    token,
  );
  return data.releaseResourceScope;
}

export async function retryReleaseResourceScope(
  token: string,
  rootKind: 'WORKFLOW' | 'WORKGROUP',
  rootId: string,
): Promise<any> {
  const data = await gql<{ retryReleaseResourceScope: any }>(
    RETRY_RELEASE_SCOPE,
    { rootKind, rootId },
    token,
  );
  return data.retryReleaseResourceScope;
}

export async function queryControllers(token: string): Promise<any[]> {
  const data = await gql<{ controllers: any[] }>(CONTROLLERS_QUERY, undefined, token);
  return data.controllers;
}

export async function queryController(token: string, id: string): Promise<any | null> {
  const data = await gql<{ controller: any | null }>(CONTROLLER_QUERY, { id }, token);
  return data.controller;
}

export async function createGraphqlSession(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ createSession: { session: any } }>(
    CREATE_SESSION,
    { input },
    token,
    headers,
  );
  return data.createSession.session;
}

export async function closeSession(token: string, id: string): Promise<boolean> {
  const data = await gql<{ closeSession: boolean }>(CLOSE_SESSION, { id }, token);
  return data.closeSession;
}

export async function querySession(token: string, id: string): Promise<any | null> {
  const data = await gql<{ session: any | null }>(SESSION_QUERY, { id }, token);
  return data.session;
}

export async function createSessionPtyToken(token: string, sessionId: string): Promise<any> {
  const data = await gql<{ createSessionPtyToken: any }>(
    CREATE_PTY_TOKEN,
    { sessionId },
    token,
  );
  return data.createSessionPtyToken;
}

export async function createGatewayViaMcp(
  fake: FakeController,
  token: string,
  sessionId: string,
  name: string,
  port: number,
): Promise<{ isError: boolean; data: any }> {
  return mcpCall(fake, token, sessionId, 'agent-gateway-tools', 'gateway_create_endpoint', {
    name,
    port,
  });
}

export async function createGraphqlGateway(
  token: string,
  controllerId: string,
  name: string,
  port: number,
): Promise<any> {
  const data = await gql<{ createGateway: any }>(
    CREATE_GATEWAY,
    { controllerId, name, port },
    token,
  );
  return data.createGateway;
}

export async function queryGateways(token: string, controllerId: string): Promise<any> {
  const data = await gql<{ gateways: any }>(GATEWAYS_QUERY, { controllerId }, token);
  return data.gateways;
}

// ---------------------------------------------------------------------------
// MCP relay
// ---------------------------------------------------------------------------

let mcpSeq = 0;

export async function relayMcpTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const requestId = `wfrs_mcp_${++mcpSeq}_${Date.now()}`;
  fake.mcpCalls.push({ serverName, toolName: name, args });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP relay timeout: ${serverName}/${name}`)), 60_000);
    const onResponse = (payload: { requestId: string; status: number; body: any }) => {
      if (payload.requestId !== requestId) return;
      clearTimeout(timer);
      fake.client.off('mcp:response', onResponse);
      resolve(payload);
    };
    fake.client.on('mcp:response', onResponse);
    fake.client.emit('mcp:request', {
      requestId,
      sessionId,
      serverName,
      token,
      body: {
        jsonrpc: '2.0',
        id: ++mcpSeq,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    });
  });
}

export async function mcpCall(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any; text: string }> {
  const response = await relayMcpTool(fake, token, sessionId, serverName, toolName, args);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const result = response.body?.result;
  if (!result) throw new Error(`MCP tool ${toolName} failed: ${JSON.stringify(response.body)}`);
  const text = String(result.content?.[0]?.text ?? '');
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { isError: result.isError === true, data, text };
}

export async function callWorkflowTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any; text: string }> {
  return mcpCall(fake, token, sessionId, 'agent-workflow-tools', toolName, args);
}

export async function callAdminTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any; text: string }> {
  return mcpCall(fake, token, sessionId, 'agent-workflow-admin-tools', toolName, args);
}

export async function callWorkgroupTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any; text: string }> {
  return mcpCall(fake, token, sessionId, 'agent-workgroup-tools', toolName, args);
}

// ---------------------------------------------------------------------------
// Session PTY
// ---------------------------------------------------------------------------

export async function connectPtyAndOpen(
  token: string,
  ptyToken: string,
  ptyId: string,
  cols = 120,
  rows = 40,
): Promise<{ socket: ClientSocket; events: Array<{ event: string; payload: any }>; close: () => void }> {
  const socket = SocketIOClient(`${CONTROLLER_API_URL}/pty`, {
    auth: { token: ptyToken },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  const events: Array<{ event: string; payload: any }> = [];
  for (const event of ['pty:started', 'pty:data', 'pty:exit', 'pty:error']) {
    socket.on(event, (payload: any) => events.push({ event, payload }));
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('PTY connect timeout')), 15_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(new Error(`PTY connect_error: ${err.message}`));
    });
  });
  socket.emit('pty:open', { ptyId, cols, rows });
  return {
    socket,
    events,
    close() {
      socket.disconnect();
    },
  };
}

// ---------------------------------------------------------------------------
// Workflow / session flow helpers
// ---------------------------------------------------------------------------

export async function waitSessionIdling(
  token: string,
  sessionId: string,
  timeoutMs = 15_000,
): Promise<void> {
  await waitFor(
    async () => {
      const session = await querySession(token, sessionId);
      return session?.status === 'idling' ? true : undefined;
    },
    timeoutMs,
    `session ${sessionId} idling`,
  );
}

export async function setupActiveWorkflow(
  token: string,
  fake: FakeController,
  workspaceId: string,
  opts: {
    isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
    name?: string;
    nodes?: any[];
    createWorkflowWorktree?: boolean;
    humanInput?: string;
    timeoutMs?: number;
  } = {},
): Promise<{
  instance: any;
  instanceId: string;
  humanNodeId: string;
  aiNodeId: string;
  aiSessionId: string;
  aiSessionToken: string;
  scopeId: string;
  scope: any;
}> {
  const instance = await instantiateWorkflow(
    token,
    workflowInstantiateInput({
      controllerId: fake.controllerId,
      workspaceId,
      name: opts.name,
      nodes: opts.nodes,
      isolationMode: opts.isolationMode !== undefined ? opts.isolationMode : 'SUB_WORKER',
      createWorkflowWorktree: opts.createWorkflowWorktree,
    }),
  );
  const human = instance.nodes.find((n: any) => n.type === 'HUMAN')!;
  const ai = instance.nodes.find((n: any) => n.type === 'AI')!;
  await completeHumanNode(token, instance.id, human.id, opts.humanInput ?? '开始执行');
  const started = await waitFor(
    async () => {
      const current = await queryWorkflowInstance(token, instance.id);
      const aiNode = current?.nodes.find((n: any) => n.id === ai.id);
      if (!aiNode?.sessionId) return undefined;
      return aiNode.status === 'RUNNING' ? { current, sessionId: String(aiNode.sessionId) } : undefined;
    },
    opts.timeoutMs ?? 20_000,
    `AI node session start for workflow ${instance.id}`,
  );
  await waitSessionIdling(token, started.sessionId, 15_000);
  const scope = started.current.resourceScope;
  if (scope) {
    await waitFor(
      async () => {
        const current = await queryWorkflowInstance(token, instance.id);
        return current?.resourceScope?.status === 'ACTIVE' ? current.resourceScope : undefined;
      },
      15_000,
      `scope ACTIVE for workflow ${instance.id}`,
    );
  }
  const fresh = await queryWorkflowInstance(token, instance.id);
  return {
    instance: fresh,
    instanceId: instance.id,
    humanNodeId: human.id,
    aiNodeId: ai.id,
    aiSessionId: started.sessionId,
    aiSessionToken: fake.sessionToken(started.sessionId),
    scopeId: fresh.resourceScope?.id ?? nulLsafe(instance.resourceScopeId),
    scope: fresh.resourceScope,
  };
}

function nulLsafe(value: unknown): string {
  return value ? String(value) : '';
}

export async function createWorkgroupAndWait(
  token: string,
  fake: FakeController,
  params: Parameters<typeof createWorkgroup>[1],
  headers?: Record<string, string>,
): Promise<{ view: any; orchestratorSessionId: string; orchestratorToken: string }> {
  const view = await createWorkgroup(token, params, headers);
  const orchestrator = (view.members as any[]).find((m) => m.slug === 'orchestrator');
  const start = await waitFor(
    () => [...fake.starts].reverse().find((entry) => entry.sessionId === orchestrator?.sessionId),
    15_000,
    `orchestrator acp:start for workgroup ${view.id}`,
  );
  await waitSessionIdling(token, orchestrator.sessionId, 15_000).catch(() => undefined);
  return {
    view,
    orchestratorSessionId: orchestrator.sessionId as string,
    orchestratorToken: start.mcpEndpoint!.token,
  };
}

// ---------------------------------------------------------------------------
// Mongo direct helpers (lazy connect; only when MONGODB_URI present)
// ---------------------------------------------------------------------------

let mongoConnected = false;

export async function connectMongoIfNeeded(): Promise<void> {
  if (!MONGODB_URI || mongoConnected) return;
  if (mongoose.connection.readyState === 1) {
    mongoConnected = true;
    return;
  }
  await mongoose.connect(MONGODB_URI, { tlsAllowInvalidCertificates: true } as never);
  mongoConnected = true;
}

export async function closeMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => undefined);
  }
  mongoConnected = false;
}

export async function getDb(): Promise<mongoose.mongo.Db> {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required for DB assertions');
  await connectMongoIfNeeded();
  if (!mongoose.connection.db) throw new Error('MongoDB connection not established');
  return mongoose.connection.db;
}

export function oid(value: string | mongoose.Types.ObjectId = new mongoose.Types.ObjectId()): mongoose.Types.ObjectId {
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value);
}

function collection(db: mongoose.mongo.Db, name: string) {
  return db.collection(name);
}

export async function readScopeDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'resourcescopes').findOne({ _id: oid(id) });
}

export async function readScopeByRoot(
  kind: 'WORKFLOW' | 'WORKGROUP',
  rootId: string,
): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'resourcescopes').findOne({ rootKind: kind, rootId: oid(rootId) });
}

export async function countScopesForRoot(rootId: string): Promise<number> {
  const db = await getDb();
  return collection(db, 'resourcescopes').countDocuments({ rootId: oid(rootId) });
}

export async function countScopeDocs(): Promise<number> {
  const db = await getDb();
  return collection(db, 'resourcescopes').countDocuments({});
}

export async function readWorkflowDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'workflowinstances').findOne({ _id: oid(id) });
}

export async function readWorkgroupDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'workgroups').findOne({ _id: oid(id) });
}

export async function readSessionDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'sessions').findOne({ _id: oid(id) });
}

export async function readGatewayDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'gateways').findOne({ _id: oid(id) });
}

export async function readControllerDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'controllers').findOne({ _id: oid(id) });
}

export async function readMemberDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return collection(db, 'workgroupmembers').findOne({ _id: oid(id) });
}

export async function setScopeFields(id: string, patch: Record<string, unknown>): Promise<void> {
  const db = await getDb();
  await collection(db, 'resourcescopes').updateOne({ _id: oid(id) }, { $set: patch });
}

export async function setWorkflowFields(id: string, patch: Record<string, unknown>): Promise<void> {
  const db = await getDb();
  await collection(db, 'workflowinstances').updateOne({ _id: oid(id) }, { $set: patch });
}

export async function setWorkgroupFields(id: string, patch: Record<string, unknown>): Promise<void> {
  const db = await getDb();
  await collection(db, 'workgroups').updateOne({ _id: oid(id) }, { $set: patch });
}

export async function setSessionStatus(id: string, status: string): Promise<void> {
  const db = await getDb();
  await collection(db, 'sessions').updateOne(
    { _id: oid(id) },
    { $set: { status, updatedAt: new Date() } },
  );
}

export async function setControllerStatus(controllerId: string, status: string): Promise<void> {
  const db = await getDb();
  await collection(db, 'controllers').updateOne(
    { _id: oid(controllerId) },
    { $set: { status, updatedAt: new Date() } },
  );
}

function normalizeSeedObjectIdOverrides(input: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...input };
  for (const key of [
    'userId',
    'tenantId',
    'controllerId',
    'workspaceId',
    'resourceWorkspaceId',
    'controllerWorkspaceId',
    'resourceScopeId',
    'workflowInstanceId',
    'workgroupInstanceId',
  ]) {
    const value = normalized[key];
    if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
      normalized[key] = oid(value);
    }
  }
  return normalized;
}

export async function seedLegacyWorkflow(rawOverrides: Record<string, unknown> = {}): Promise<string> {
  const overrides = normalizeSeedObjectIdOverrides(rawOverrides);
  const db = await getDb();
  const id = oid();
  const now = new Date();
  const userId = oid(String(overrides.userId ?? new mongoose.Types.ObjectId()));
  const doc: Record<string, unknown> = {
    _id: id,
    userId,
    tenantId: overrides.tenantId ?? userId,
    controllerId: oid(),
    workspaceId: oid(),
    resourceWorkspaceId: null,
    configuredWorkflowId: null,
    name: `legacy-wf-${id.toString().slice(-6)}`,
    nodes: [
      {
        nodeId: oid().toString(),
        nodeKey: 'input',
        type: 'HUMAN',
        name: '需求输入',
        stage: '阶段一',
        status: 'READY',
        dependsOn: [],
        createdAt: now,
        reworkCount: 0,
      },
    ],
    currentNodeNames: [],
    blackboard: {},
    blackboardTrash: {},
    blackboardUpdatedAt: {},
    additionalPrompts: {},
    finishedAt: null,
    deletedAt: null,
    archivedAt: null,
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    worktreeCleanupFailed: false,
    continuationHistory: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await collection(db, 'workflowinstances').insertOne(doc as never);
  return id.toString();
}

export async function seedLegacyWorkgroup(rawOverrides: Record<string, unknown> = {}): Promise<string> {
  const overrides = normalizeSeedObjectIdOverrides(rawOverrides);
  const db = await getDb();
  const id = oid();
  const now = new Date();
  const userId = oid(String(overrides.userId ?? new mongoose.Types.ObjectId()));
  const doc: Record<string, unknown> = {
    _id: id,
    userId,
    tenantId: overrides.tenantId ?? userId,
    workspaceId: overrides.workspaceId ?? userId,
    controllerWorkspaceId: oid(),
    name: `legacy-wg-${id.toString().slice(-6)}`,
    goal: 'legacy goal',
    controllerId: oid(),
    agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'mimo', initNewWorktree: false },
    worktreeMode: 'NONE',
    worktreePath: null,
    worktreeBranch: null,
    worktreeCleanupState: 'NONE',
    status: 'ACTIVE',
    archivedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await collection(db, 'workgroups').insertOne(doc as never);
  return id.toString();
}

export async function seedStaleBinding(
  scopeId: string,
  binding: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  const row = {
    controllerId: oid(String(binding.controllerId)),
    generation: Number(binding.generation ?? 0),
    status: String(binding.status ?? 'RELEASE_FAILED'),
    error: binding.error ?? null,
    recordedAt: binding.recordedAt ? new Date(String(binding.recordedAt)) : new Date(),
  };
  await collection(db, 'resourcescopes').updateOne(
    { _id: oid(scopeId) },
    { $push: { staleBindings: row } as any },
  );
}

export async function seedResourceScope(input: {
  userId: string;
  tenantId?: string;
  resourceWorkspaceId?: string | null;
  rootKind: 'WORKFLOW' | 'WORKGROUP';
  rootId: string;
  rootName?: string;
  controllerId: string;
  isolationMode?: 'SUB_WORKER' | 'SHARED';
  status?: string;
  degradeReason?: string | null;
  releaseError?: string | null;
  releaseReason?: string | null;
  releaseAttempts?: number;
  generation?: number;
  runtime?: Record<string, unknown> | null;
  staleBindings?: Array<Record<string, unknown>>;
  releasedAt?: Date | null;
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  const scope = {
    _id: id,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId ?? input.userId),
    resourceWorkspaceId: input.resourceWorkspaceId ? oid(input.resourceWorkspaceId) : null,
    rootKind: input.rootKind,
    rootId: oid(input.rootId),
    rootName: input.rootName ?? `scope-root-${input.rootId.slice(-6)}`,
    controllerId: oid(input.controllerId),
    isolationMode: input.isolationMode ?? 'SUB_WORKER',
    status: input.status ?? 'NONE',
    degradeReason: input.degradeReason ?? null,
    releaseError: input.releaseError ?? null,
    releaseReason: input.releaseReason ?? null,
    releaseAttempts: input.releaseAttempts ?? 0,
    generation: input.generation ?? 0,
    runtime: input.runtime ?? null,
    staleBindings: (input.staleBindings ?? []).map((binding) => ({
      controllerId: oid(String(binding.controllerId)),
      generation: Number(binding.generation ?? 0),
      status: String(binding.status ?? 'RELEASE_FAILED'),
      error: binding.error ?? null,
      recordedAt: binding.recordedAt ? new Date(String(binding.recordedAt)) : now,
    })),
    releasedAt: input.releasedAt ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await collection(db, 'resourcescopes').insertOne(scope as never);
  return id.toString();
}

export async function seedWorkflowRoot(input: {
  userId: string;
  tenantId?: string;
  controllerId: string;
  workspaceId: string;
  resourceWorkspaceId: string;
  name?: string;
  resourceScopeId?: string | null;
  resourceScopeRelation?: 'OWNED' | 'INHERITED' | null;
  isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  archivedAt?: Date | null;
  deletedAt?: Date | null;
  finishedAt?: Date | null;
  workflowWorktreePath?: string | null;
  workflowWorktreeBranch?: string | null;
  nodes?: any[];
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  const nodes =
    input.nodes ??
    [
      {
        nodeId: oid().toString(),
        nodeKey: 'input',
        type: 'HUMAN',
        name: '需求输入',
        stage: '阶段一',
        status: 'READY',
        dependsOn: [],
        createdAt: now,
        reworkCount: 0,
      },
    ];
  await collection(db, 'workflowinstances').insertOne({
    _id: id,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId ?? input.userId),
    controllerId: oid(input.controllerId),
    workspaceId: oid(input.workspaceId),
    resourceWorkspaceId: oid(input.resourceWorkspaceId),
    configuredWorkflowId: null,
    name: input.name ?? `wf-seed-${id.toString().slice(-6)}`,
    nodes,
    currentNodeNames: [],
    blackboard: {},
    blackboardTrash: {},
    blackboardUpdatedAt: {},
    additionalPrompts: {},
    finishedAt: input.finishedAt ?? null,
    deletedAt: input.deletedAt ?? null,
    archivedAt: input.archivedAt ?? null,
    workflowWorktreePath: input.workflowWorktreePath ?? null,
    workflowWorktreeBranch: input.workflowWorktreeBranch ?? null,
    worktreeCleanupFailed: false,
    continuationHistory: [],
    resourceScopeId: input.resourceScopeId ? oid(input.resourceScopeId) : null,
    resourceScopeRelation: input.resourceScopeRelation ?? null,
    isolationMode: input.isolationMode ?? null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return id.toString();
}

export async function seedWorkgroupRoot(input: {
  userId: string;
  tenantId?: string;
  controllerId: string;
  workspaceId: string;
  controllerWorkspaceId?: string;
  name?: string;
  resourceScopeId?: string | null;
  resourceScopeRelation?: 'OWNED' | 'INHERITED' | null;
  isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  status?: string;
  archivedAt?: Date | null;
  deletedAt?: Date | null;
  worktreeMode?: string;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  worktreeCleanupState?: string;
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  await collection(db, 'workgroups').insertOne({
    _id: id,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId ?? input.userId),
    workspaceId: oid(input.workspaceId),
    controllerWorkspaceId: oid(input.controllerWorkspaceId ?? new mongoose.Types.ObjectId()),
    name: input.name ?? `wg-seed-${id.toString().slice(-6)}`,
    goal: 'seed goal',
    controllerId: oid(input.controllerId),
    agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'mimo', initNewWorktree: false },
    worktreeMode: input.worktreeMode ?? 'NONE',
    worktreePath: input.worktreePath ?? null,
    worktreeBranch: input.worktreeBranch ?? null,
    worktreeCleanupState: input.worktreeCleanupState ?? 'NONE',
    status: input.status ?? 'ACTIVE',
    archivedAt: input.archivedAt ?? null,
    deletedAt: input.deletedAt ?? null,
    resourceScopeId: input.resourceScopeId ? oid(input.resourceScopeId) : null,
    resourceScopeRelation: input.resourceScopeRelation ?? null,
    isolationMode: input.isolationMode ?? null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return id.toString();
}

export async function seedSessionDoc(input: {
  userId: string;
  tenantId?: string;
  workspaceId: string;
  controllerId: string;
  status?: string;
  title?: string;
  resourceScopeId?: string | null;
  workflowInstanceId?: string | null;
  workgroupInstanceId?: string | null;
  controllerWorkspaceId?: string | null;
  cwd?: string;
  endedAt?: Date | null;
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  await collection(db, 'sessions').insertOne({
    _id: id,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId ?? input.userId),
    workspaceId: oid(input.workspaceId),
    controllerId: oid(input.controllerId),
    controllerName: 'fake-seed',
    acpServerType: 'opencode',
    status: input.status ?? 'idling',
    title: input.title ?? `seed-session-${id.toString().slice(-6)}`,
    cwd: input.cwd ?? '/home/fake/ws',
    controllerWorkspaceId: input.controllerWorkspaceId ? oid(input.controllerWorkspaceId) : null,
    workflowInstanceId: input.workflowInstanceId ? oid(input.workflowInstanceId) : null,
    workgroupInstanceId: input.workgroupInstanceId ? oid(input.workgroupInstanceId) : null,
    resourceScopeId: input.resourceScopeId ? oid(input.resourceScopeId) : null,
    archivedAt: null,
    endedAt: input.endedAt ?? null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return id.toString();
}

export async function seedGatewayDoc(input: {
  userId: string;
  tenantId?: string;
  controllerId: string;
  name?: string;
  port?: number;
  resourceScopeId?: string | null;
  status?: string;
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  await collection(db, 'gateways').insertOne({
    _id: id,
    controllerId: oid(input.controllerId),
    userId: oid(input.userId),
    tenantId: oid(input.tenantId ?? input.userId),
    name: input.name ?? `gw-${id.toString().slice(-6)}`,
    port: input.port ?? 3000 + (Math.floor(Math.random() * 1000) + 1),
    status: input.status ?? 'active',
    resourceScopeId: input.resourceScopeId ? oid(input.resourceScopeId) : null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return id.toString();
}

export async function seedTeamMemberSessionsAndGateway(input?: {
  workspaceId?: string;
}): Promise<void> {
  // helper intentionally left minimal; team fixtures use seedSessionDoc / seedGatewayDoc directly
  void input;
}

export async function getWorkspaceContext(token: string): Promise<any> {
  const data = await gql<any>('query { myWorkspaces { id name type } }', undefined, token);
  return data.myWorkspaces;
}

export async function addTeamMember(
  tenantId: string,
  username: string,
  role: 'admin' | 'developer' = 'developer',
): Promise<void> {
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  const res = await fetch(`${AGENT_API_BASE}/internal/tenants/${tenantId}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ username, role }),
  });
  if (![200, 201].includes(res.status)) {
    throw new Error(`add team member failed: ${res.status} ${await res.text()}`);
  }
}

export async function createTeamWorkspaceFixture(
  userToken: string,
  username: string,
  role: 'admin' | 'developer' = 'admin',
): Promise<{ tenantId: string; globalWorkspaceId: string; workspaceId: string }> {
  // 本地实现避免职责耦合：与 support/control-plane createTeamWorkspace 同口径
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  const name = `wfrs-team-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 60);
  const teamRes = await fetch(`${AGENT_API_BASE}/internal/tenants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name }),
  });
  if (teamRes.status !== 201) {
    throw new Error(`create team failed: ${teamRes.status} ${await teamRes.text()}`);
  }
  const team = (await teamRes.json()) as {
    tenant: { id: string };
    globalWorkspace: { id: string };
  };
  await addTeamMember(team.tenant.id, username, role);
  if (role !== 'admin') {
    return {
      tenantId: team.tenant.id,
      globalWorkspaceId: team.globalWorkspace.id,
      workspaceId: team.globalWorkspace.id,
    };
  }
  const created = await gql<{ createTenantWorkspace: { id: string } }>(
    'mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }',
    { name: `wfrs-ws-${Date.now().toString(36)}` },
    userToken,
    { 'x-workspace-id': team.globalWorkspace.id },
  );
  return {
    tenantId: team.tenant.id,
    globalWorkspaceId: team.globalWorkspace.id,
    workspaceId: created.createTenantWorkspace.id,
  };
}

// ---------------------------------------------------------------------------
// Redis helpers (lazy connect; only when REDIS_URL present)
// ---------------------------------------------------------------------------

let redisClient: Redis | null = null;

export function getRedis(): Redis {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for Redis assertions');
  if (!redisClient) {
    redisClient = new Redis(REDIS_URL, {
      ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      retryStrategy: () => null,
      enableOfflineQueue: true,
    });
  }
  return redisClient;
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    redisClient.disconnect();
    redisClient = null;
  }
}

export interface RedisWatcher {
  channel: string;
  events: any[];
  waitFor: (predicate: (event: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => Promise<void>;
}

export async function watchRedis(
  channel: string,
  filter?: (event: any) => boolean,
): Promise<RedisWatcher> {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for Redis assertions');
  const subscriber = new Redis(REDIS_URL, {
    ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
    retryStrategy: () => null,
  });
  const events: any[] = [];
  subscriber.on('message', (chan, message) => {
    if (chan !== channel) return;
    try {
      const parsed = JSON.parse(message);
      if (!filter || filter(parsed)) events.push(parsed);
    } catch {
      // ignore malformed
    }
  });
  await subscriber.subscribe(channel);
  return {
    channel,
    events,
    async waitFor(predicate, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = events.find(predicate);
        if (hit) return hit;
        await sleep(50);
      }
      throw new Error(`Redis ${channel} timeout; events=${JSON.stringify(events)}`);
    },
    async close() {
      try {
        await subscriber.unsubscribe(channel);
      } catch {
        // ignore
      }
      subscriber.disconnect();
    },
  };
}

export async function publishChannel(channel: string, payload: Record<string, unknown>): Promise<void> {
  await getRedis().publish(channel, JSON.stringify(payload));
}

export async function publishScopeResult(
  requestId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await setScopeResult(requestId, payload);
  const eventType =
    typeof payload.type === 'string'
      ? payload.type
      : payload.runtime
        ? 'scope:init:result'
        : 'scope:release:result';
  await publishChannel('scope:status', {
    event: eventType,
    type: eventType,
    ...payload,
    requestId,
    success: payload.success === true,
  });
}

export async function setScopeResult(
  requestId: string,
  payload: Record<string, unknown>,
  ttlSeconds = 60,
): Promise<void> {
  await getRedis().set(`scope:result:${requestId}`, JSON.stringify(payload), 'EX', ttlSeconds);
}

export async function readScopeResult(
  requestId: string,
): Promise<{ raw: string | null; ttl: number; parsed: any | null }> {
  const redis = getRedis();
  const raw = await redis.get(`scope:result:${requestId}`);
  const ttl = await redis.ttl(`scope:result:${requestId}`);
  let parsed: any = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  return { raw, ttl, parsed };
}

export async function deleteRedisKey(key: string): Promise<void> {
  await getRedis().del(key);
}

export { createFrontUser };
