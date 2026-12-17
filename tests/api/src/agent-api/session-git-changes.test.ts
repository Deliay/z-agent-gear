import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createServer, type Server } from 'node:http';
import Redis from 'ioredis';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { startMockGitHubServer, type MockGitHubServer } from '../mock-github-server.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;
const GITHUB_API_BASE = process.env.GITHUB_API_BASE ?? '';
const MODEL_BASE = process.env.CLOUD_HOST_MODEL_BASE_URL ?? '';

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
}

const CREATE_KEY = `mutation CreateControllerKey($input: CreateKeyInput!) { createControllerKey(input: $input) { key { id name } rawKey } }`;
const CREATE_WORKSPACE = `mutation CreateWorkspace($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id controllerId path } }`;
const CREATE_SESSION = `mutation CreateSession($input: CreateSessionInput!) { createSession(input: $input) { session { id status acpServerType cwd worktreePath currentBranch: worktreeBranch } } }`;
const DELETE_SESSION = `mutation Delete($id: ID!) { deleteSession(id: $id) }`;

const SESSION_GIT_STATUS = `query SessionGitStatus($sessionId: ID!) {
  sessionGitStatus(sessionId: $sessionId) {
    isGitRepo currentBranch baseBranch ahead behind totalCount
    staged { path oldPath changeType binary additions deletions }
    unstaged { path changeType binary additions deletions }
    untracked { path changeType binary }
  }
}`;
const SESSION_GIT_DIFF = `query SessionGitDiff(
  $sessionId: ID! $scope: GitDiffScope! $filePath: String $staged: Boolean
  $baseBranch: String $fromCheckpointId: ID $toCheckpointId: ID
) {
  sessionGitDiff(
    sessionId: $sessionId scope: $scope filePath: $filePath staged: $staged
    baseBranch: $baseBranch fromCheckpointId: $fromCheckpointId toCheckpointId: $toCheckpointId
  ) {
    scope baseBranch fromRef toRef filePath patch truncated sizeBytes generatedAt
    files { path oldPath changeType binary additions deletions }
  }
}`;
const STAGE = `mutation Stage($sessionId: ID!, $paths: [String!]!, $staged: Boolean!) {
  stageSessionGitFiles(sessionId: $sessionId, paths: $paths, staged: $staged) {
    success code error status { totalCount staged { path } }
  }
}`;
const COMMIT = `mutation Commit($sessionId: ID!, $message: String!, $stageAll: Boolean) {
  commitSessionChanges(sessionId: $sessionId, message: $message, stageAll: $stageAll) {
    success commitSha code error status { totalCount }
  }
}`;
const PUSH = `mutation Push($sessionId: ID!) {
  pushSessionBranch(sessionId: $sessionId) { success branch remote ahead behind code error }
}`;
const CREATE_PR = `mutation CreatePr($sessionId: ID!, $title: String!, $body: String, $baseBranch: String, $draft: Boolean) {
  createSessionPullRequest(sessionId: $sessionId, title: $title, body: $body, baseBranch: $baseBranch, draft: $draft) {
    success created code error
    pullRequest { number url title state draft baseBranch headBranch source }
  }
}`;
const PULL_REQUEST = `query PullRequest($sessionId: ID!) {
  sessionPullRequest(sessionId: $sessionId) { number url title state draft baseBranch headBranch source }
}`;
const GENERATE_MESSAGE = `mutation GenerateMessage($sessionId: ID!) {
  generateSessionCommitMessage(sessionId: $sessionId) { message model truncatedInput }
}`;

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

interface FakeGitFileEntry {
  path: string;
  oldPath?: string;
  changeType: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  binary: boolean;
  additions?: number | null;
  deletions?: number | null;
}

interface FakeController {
  socket: ClientSocket;
  controllerId: string;
  statusPayloads: Array<Record<string, unknown>>;
  diffPayloads: Array<Record<string, unknown>>;
  stagePayloads: Array<Record<string, unknown>>;
  commitPayloads: Array<Record<string, unknown>>;
  pushPayloads: Array<Record<string, unknown>>;
  prPayloads: Array<Record<string, unknown>>;
  statusResult: Record<string, unknown>;
  diffResult: Record<string, unknown>;
  commitResult: Record<string, unknown>;
  stageResult: Record<string, unknown>;
  pushResult: Record<string, unknown>;
  prResult: Record<string, unknown>;
  prViewResult: Record<string, unknown>;
  silentDiff: boolean;
}

interface QueryResult<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

describe('会话内 Git 变更总览与一键交付闭环 API（API-GDC）', () => {
  let user: FrontUser;
  let otherUser: FrontUser;
  let controller: FakeController;
  let workspaceId = '';
  let workspacePath = '';
  let sessionId = '';
  let otherSessionId = '';
  let githubMock: MockGitHubServer | null = null;
  let githubRepoSeeded = false;
  let modelMock: Server | null = null;
  let modelVariant: 'success' | '402' | '500' = 'success';

  async function query<T>(gql: string, variables: Record<string, unknown>, token = user.token): Promise<QueryResult<T>> {
    const res = await gqlRequest(gql, variables, token);
    return (await res.json()) as QueryResult<T>;
  }

  async function registerFakeController(token: string): Promise<FakeController> {
    const keyBody = await query<{ createControllerKey: { rawKey: string } }>(
      CREATE_KEY,
      { input: { name: `gdc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
      token,
    );
    expect(keyBody.errors).toBeUndefined();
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
    socket.emit('register', { key: rawKey, hostname: `gdc-host-${Date.now()}`, version: '2.0.0', homeDir: '/home/fake', platform: 'linux' });
    const registered = await waitForEvent<{ controllerId: string }>(socket, 'registered');
    // controller-api 心跳超时会置 offline；长套件需持续心跳避免后续命令被判控制器离线
    const heartbeat = setInterval(() => socket.emit('heartbeat'), 15_000);
    socket.on('disconnect', () => clearInterval(heartbeat));

    const fake: FakeController = {
      socket,
      controllerId: registered.controllerId,
      statusPayloads: [],
      diffPayloads: [],
      stagePayloads: [],
      commitPayloads: [],
      pushPayloads: [],
      prPayloads: [],
      statusResult: {
        isGitRepo: true,
        isClean: false,
        currentBranch: 'feat/x',
        baseBranch: 'main',
        ahead: 2,
        behind: 1,
        gitTopLevel: workspacePath,
        originUrl: 'git@github.com:owner/repo.git',
        hasUpstream: true,
        staged: [],
        unstaged: [],
        untracked: [],
      },
      diffResult: {
        files: [{ path: 'src/a.ts', changeType: 'modified', binary: false, additions: 2, deletions: 1 }],
        truncated: false,
        sizeBytes: 12,
      },
      commitResult: { success: true, commitHash: 'abc1234' },
      stageResult: { success: true },
      pushResult: { success: true, branch: 'feat/x', remote: 'origin', ahead: 0, behind: 0 },
      prResult: { success: true, number: 42, url: 'https://github.com/owner/repo/pull/42', existed: false },
      prViewResult: { success: false, existed: false, code: 'GH_UNAVAILABLE' },
      silentDiff: false,
    };

    socket.on('acp:check', (payload: { requestId: string }) => {
      socket.emit('acp:check:result', {
        requestId: payload.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });
    socket.on('acp:start', (payload: Record<string, unknown>) => {
      socket.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: 'ext_gdc',
        modes: [],
        availableModels: [{ id: 'mock-model', name: 'mock', provider: 'mock' }],
        configOptions: [],
        capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.0.0' } },
      });
    });
    socket.on('acp:stop', (payload: { sessionId: string }) => {
      socket.emit('acp:stopped', { sessionId: payload.sessionId, reason: 'user_delete' });
    });
    socket.on('git:worktree:add', (payload: { requestId: string; worktreePath: string; branch: string }) => {
      const expanded = payload.worktreePath.replace(/^~\//, '/home/fake/');
      socket.emit('git:worktree:add:result', {
        requestId: payload.requestId,
        success: true,
        worktreePath: expanded,
        branch: payload.branch,
      });
    });
    socket.on('git:worktree:remove', (payload: { requestId: string }) => {
      socket.emit('git:worktree:remove:result', { requestId: payload.requestId, success: true });
    });
    socket.on('git:worktree:list', (payload: { requestId: string }) => {
      socket.emit('git:worktree:list:result', { requestId: payload.requestId, success: true, worktrees: [] });
    });
    socket.on('fs:remove-dir', (payload: { requestId: string }) => {
      socket.emit('fs:remove-dir:result', { requestId: payload.requestId, success: true });
    });
    socket.on('git:check', (payload: { requestId: string }) => {
      socket.emit('git:check:result', {
        requestId: payload.requestId,
        isGitRepo: true,
        topLevel: workspacePath,
      });
    });
    socket.on('git:status', (payload: Record<string, unknown>) => {
      fake.statusPayloads.push(payload);
      socket.emit('git:status:result', { requestId: payload.requestId, ...fake.statusResult });
    });
    socket.on('git:diff', (payload: Record<string, unknown>) => {
      fake.diffPayloads.push(payload);
      if (fake.silentDiff) return;
      socket.emit('git:diff:result', { requestId: payload.requestId, ...fake.diffResult });
    });
    socket.on('git:stage', (payload: Record<string, unknown>) => {
      fake.stagePayloads.push(payload);
      socket.emit('git:stage:result', { requestId: payload.requestId, ...fake.stageResult });
    });
    socket.on('git:commit', (payload: Record<string, unknown>) => {
      fake.commitPayloads.push(payload);
      socket.emit('git:commit:result', { requestId: payload.requestId, ...fake.commitResult });
    });
    socket.on('git:push', (payload: Record<string, unknown>) => {
      fake.pushPayloads.push(payload);
      socket.emit('git:push:result', { requestId: payload.requestId, ...fake.pushResult });
    });
    socket.on('git:pr', (payload: Record<string, unknown>) => {
      fake.prPayloads.push(payload);
      const result = payload.action === 'view' ? fake.prViewResult : fake.prResult;
      socket.emit('git:pr:result', { requestId: payload.requestId, ...result });
    });

    return fake;
  }

  async function createWorkspace(token: string, path: string, ctrlId = controller.controllerId): Promise<string> {
    const body = await query<{ createWorkspace: { id: string } }>(
      CREATE_WORKSPACE,
      { input: { controllerId: ctrlId, path } },
      token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    return body.data!.createWorkspace.id;
  }

  async function waitSessionIdling(id: string, token: string): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const body = await query<{ session: { status: string } }>(
        `query Session($id: ID!) { session(id: $id) { id status } }`,
        { id },
        token,
      );
      if (body.data?.session?.status === 'idling') return;
      await sleep(200);
    }
    throw new Error('session did not reach idling');
  }

  async function createSession(
    targetWorkspaceId: string,
    token: string,
    ctrlId = controller.controllerId,
  ): Promise<string> {
    const body = await query<{ createSession: { session: { id: string } } }>(
      CREATE_SESSION,
      { input: { controllerId: ctrlId, acpServerType: 'opencode', workspaceId: targetWorkspaceId } },
      token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const id = body.data!.createSession.session.id;
    await waitSessionIdling(id, token);
    return id;
  }

  async function seedGithubRepo(): Promise<void> {
    if (githubRepoSeeded || !MONGODB_URI) return;
    const session = await mongoose.connection
      .collection('sessions')
      .findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    const accountId = new mongoose.Types.ObjectId();
    const githubUserId = 9001;
    await mongoose.connection.collection('githubaccounts').deleteMany({ userId: user.userId });
    await mongoose.connection.collection('githubaccounts').insertOne({
      _id: accountId,
      userId: user.userId,
      tenantId: user.tenantId,
      workspaceId: session?.workspaceId ? String(session.workspaceId) : null,
      githubUserId,
      githubLogin: 'octo-test',
      accessToken: 'encrypted',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await mongoose.connection.collection('githubinstallations').insertOne({
      accountId,
      githubUserId,
      installationId: 1_000_000 + (Date.now() % 100_000),
      accountLogin: 'octo-test',
      accountType: 'Organization',
      repos: [
        {
          repoId: 7001,
          repoName: 'repo',
          fullName: 'owner/repo',
          private: false,
          permissions: { read: true, write: true },
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    githubRepoSeeded = true;
  }

  async function startModelMock(): Promise<void> {
    if (!MODEL_BASE) return;
    const port = Number(new URL(MODEL_BASE).port || 80);
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (modelVariant === '402') {
          res.writeHead(402, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'payment required' } }));
          return;
        }
        if (modelVariant === '500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'gateway down' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'cmpl-mock-1',
            object: 'chat.completion',
            created: 0,
            model: 'mock-commit-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'feat: mock' }, finish_reason: 'stop' },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.once('error', () => resolve());
      server.listen(port, () => {
        modelMock = server;
        resolve();
      });
    });
  }

  async function createWorktreeSession(
    targetWorkspaceId: string,
    token: string,
    ctrlId = controller.controllerId,
  ): Promise<{ id: string; worktreePath: string }> {
    const body = await query<{
      createSession: { session: { id: string; worktreePath: string | null } };
    }>(
      CREATE_SESSION,
      {
        input: {
          controllerId: ctrlId,
          acpServerType: 'opencode',
          workspaceId: targetWorkspaceId,
          enableWorktree: true,
          worktreeBranchSuffix: `gdc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
      },
      token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const created = body.data!.createSession.session;
    await waitSessionIdling(created.id, token);
    return { id: created.id, worktreePath: created.worktreePath ?? '' };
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
    if (GITHUB_API_BASE) {
      const port = Number(new URL(GITHUB_API_BASE).port || 80);
      githubMock = await startMockGitHubServer({ port });
    }
    await startModelMock();
    controller = await registerFakeController(user.token);
    workspacePath = `/tmp/gdc-ws-${Date.now()}`;
    workspaceId = await createWorkspace(user.token, workspacePath);
    sessionId = await createSession(workspaceId, user.token);
    const otherController = await registerFakeController(otherUser.token);
    const otherWorkspace = await createWorkspace(
      otherUser.token,
      `/tmp/gdc-other-${Date.now()}`,
      otherController.controllerId,
    );
    otherSessionId = await createSession(otherWorkspace, otherUser.token, otherController.controllerId);
  }, 180_000);

  afterAll(async () => {
    if (sessionId) await query(DELETE_SESSION, { id: sessionId }).catch(() => {});
    if (otherSessionId) await query(DELETE_SESSION, { id: otherSessionId }, otherUser.token).catch(() => {});
    controller?.socket.disconnect();
    if (githubMock) await githubMock.close();
    if (modelMock) await new Promise<void>((resolve) => modelMock!.close(() => resolve()));
    if (MONGODB_URI) await mongoose.disconnect();
  });

  beforeEach(() => {
    controller.statusPayloads.length = 0;
    controller.diffPayloads.length = 0;
    controller.stagePayloads.length = 0;
    controller.commitPayloads.length = 0;
    controller.pushPayloads.length = 0;
    controller.prPayloads.length = 0;
    controller.silentDiff = false;
    controller.prViewResult = { success: false, existed: false, code: 'GH_UNAVAILABLE' };
    controller.statusResult = {
      isGitRepo: true,
      isClean: false,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 2,
      behind: 1,
      gitTopLevel: workspacePath,
      originUrl: null,
      hasUpstream: true,
      hasRemoteBranch: true,
      staged: [],
      unstaged: [],
      untracked: [],
    };
    controller.diffResult = {
      files: [{ path: 'src/a.ts', changeType: 'modified', binary: false, additions: 2, deletions: 1 }],
      truncated: false,
      sizeBytes: 12,
    };
    controller.commitResult = { success: true, commitHash: 'abc1234' };
    controller.stageResult = { success: true };
    controller.pushResult = { success: true, branch: 'feat/x', remote: 'origin', ahead: 0, behind: 0 };
    controller.prResult = { success: true, number: 42, url: 'https://github.com/owner/repo/pull/42', existed: false };
  });

  it('API-GDC1 sessionGitStatus 黄金路径：三清单/MM 去重/分支状态', async () => {
    controller.statusResult = {
      ...controller.statusResult,
      staged: [
        { path: 'a.ts', changeType: 'modified', binary: false, additions: 1, deletions: 0 },
        { path: 'c.ts', changeType: 'modified', binary: false, additions: 1, deletions: 1 },
        { path: 'new.ts', oldPath: 'old.ts', changeType: 'renamed', binary: false },
      ],
      unstaged: [{ path: 'c.ts', changeType: 'modified', binary: false, additions: 2, deletions: 2 }],
      untracked: [{ path: 'u.ts', changeType: 'untracked', binary: false }],
    };

    const body = await query<{ sessionGitStatus: Record<string, unknown> }>(SESSION_GIT_STATUS, { sessionId });
    expect(body.errors).toBeUndefined();
    const status = body.data!.sessionGitStatus as {
      isGitRepo: boolean;
      currentBranch: string;
      baseBranch: string;
      ahead: number;
      behind: number;
      totalCount: number;
      staged: FakeGitFileEntry[];
    };
    expect(status.isGitRepo).toBe(true);
    expect(status.currentBranch).toBe('feat/x');
    expect(status.baseBranch).toBe('main');
    expect(status.ahead).toBe(2);
    expect(status.behind).toBe(1);
    expect(status.totalCount).toBe(4);
    expect(status.staged.find((entry) => entry.path === 'new.ts')?.oldPath).toBe('old.ts');
    expect(controller.statusPayloads[0]).toMatchObject({ path: workspacePath });
  });

  it('API-GDC2 非 Git 空态 + 他人会话不泄露存在性', async () => {
    controller.statusResult = {
      isGitRepo: false,
      isClean: true,
      staged: [],
      unstaged: [],
      untracked: [],
    };
    const empty = await query<{ sessionGitStatus: { isGitRepo: boolean; totalCount: number } }>(
      SESSION_GIT_STATUS,
      { sessionId },
    );
    expect(empty.errors).toBeUndefined();
    expect(empty.data!.sessionGitStatus).toMatchObject({ isGitRepo: false, totalCount: 0 });

    const foreign = await query(SESSION_GIT_STATUS, { sessionId }, otherUser.token);
    expect(foreign.errors?.[0]?.message).toBe('Session not found');
  });

  it('API-GDC3/4 sessionGitDiff WORKING_TREE 与 VS_BASE 载荷透传', async () => {
    controller.diffResult = {
      files: [{ path: 'src/a.ts', changeType: 'modified', binary: false, additions: 2, deletions: 1 }],
      filePath: 'src/a.ts',
      patch: '@@ -1 +1 @@\n-a\n+b\n',
      truncated: false,
      sizeBytes: 18,
    };

    const working = await query<{ sessionGitDiff: Record<string, unknown> }>(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'WORKING_TREE',
      filePath: 'src/a.ts',
      staged: true,
    });
    expect(working.errors).toBeUndefined();
    expect(working.data!.sessionGitDiff).toMatchObject({
      scope: 'WORKING_TREE',
      filePath: 'src/a.ts',
      truncated: false,
      sizeBytes: 18,
    });
    expect(controller.diffPayloads[0]).toMatchObject({
      scope: 'WORKING_TREE',
      filePath: 'src/a.ts',
      staged: true,
    });
    expect(working.data!.sessionGitDiff.patch).toBeTruthy();
    expect(working.data!.sessionGitDiff.generatedAt).toBeTruthy();

    // staged=false / 缺省：载荷三态逐字透传（缺省不带 staged 字段 = HEAD 合并视图）
    controller.diffPayloads.length = 0;
    await query(SESSION_GIT_DIFF, { sessionId, scope: 'WORKING_TREE', filePath: 'src/a.ts', staged: false });
    expect(controller.diffPayloads[0]).toMatchObject({ scope: 'WORKING_TREE', filePath: 'src/a.ts', staged: false });
    await query(SESSION_GIT_DIFF, { sessionId, scope: 'WORKING_TREE', filePath: 'src/a.ts' });
    expect(controller.diffPayloads[1]).not.toHaveProperty('staged');

    // 目录汇总：不带 filePath 时 files 恒返回（stat 口径）
    const summary = await query<{ sessionGitDiff: { files: FakeGitFileEntry[] } }>(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'WORKING_TREE',
    });
    expect(summary.data!.sessionGitDiff.files).toHaveLength(1);
    expect(summary.data!.sessionGitDiff.files[0]).toMatchObject({ path: 'src/a.ts', additions: 2, deletions: 1 });

    // VS_BASE 缺省 baseBranch：取工作区默认分支解析值回显
    controller.diffPayloads.length = 0;
    await query(SESSION_GIT_DIFF, { sessionId, scope: 'VS_BASE' });
    expect(controller.diffPayloads[0]).toMatchObject({ scope: 'VS_BASE' });

    await query(SESSION_GIT_DIFF, { sessionId, scope: 'VS_BASE', baseBranch: 'main' });
    expect(controller.diffPayloads[1]).toMatchObject({ scope: 'VS_BASE', baseBranch: 'main' });

    controller.diffResult = { files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' };
    const missing = await query(SESSION_GIT_DIFF, { sessionId, scope: 'VS_BASE', baseBranch: 'nope' });
    expect(missing.errors?.[0]?.extensions?.code).toBe('BASE_REF_NOT_FOUND');
    expect(missing.errors?.[0]?.message).toBe('基准分支不存在，无法对比');
  });

  it.skipIf(!MONGODB_URI)('API-GDC5 CHECKPOINT_RANGE 将 checkpoint 解析为 commitSha（需 MONGODB_URI）', async () => {
    const checkpoints = mongoose.connection.collection('sessioncheckpoints');
    const fromId = new mongoose.Types.ObjectId();
    const toId = new mongoose.Types.ObjectId();
    await checkpoints.insertMany([
      {
        _id: fromId,
        sessionId: new mongoose.Types.ObjectId(sessionId),
        turnSeq: 1,
        commitSha: 'from-sha',
        treeSha: 'from-tree',
        changedFilesCount: 1,
        partial: false,
        skippedPaths: [],
        isPreRevert: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: toId,
        sessionId: new mongoose.Types.ObjectId(sessionId),
        turnSeq: 2,
        commitSha: 'to-sha',
        treeSha: 'to-tree',
        changedFilesCount: 1,
        partial: false,
        skippedPaths: [],
        isPreRevert: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const body = await query<{ sessionGitDiff: { fromRef: string; toRef: string } }>(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: String(fromId),
      toCheckpointId: String(toId),
    });
    expect(body.errors).toBeUndefined();
    expect(body.data!.sessionGitDiff).toMatchObject({ fromRef: 'from-sha', toRef: 'to-sha' });
    expect(controller.diffPayloads.at(-1)).toMatchObject({ fromRef: 'from-sha', toRef: 'to-sha' });

    // toCheckpointId 缺省：toRef 为 null（= 当前工作区，不造兜底值）
    controller.diffPayloads.length = 0;
    const openEnded = await query<{ sessionGitDiff: { fromRef: string; toRef: string | null } }>(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: String(fromId),
    });
    expect(openEnded.errors).toBeUndefined();
    expect(openEnded.data!.sessionGitDiff).toMatchObject({ fromRef: 'from-sha', toRef: null });
    expect(controller.diffPayloads.at(-1)).toMatchObject({ fromRef: 'from-sha' });
    expect(controller.diffPayloads.at(-1)).not.toHaveProperty('toRef');

    // 区间反向（to 早于 from）：按 commitSha 逐字透传，控制器不感知 checkpoint 语义
    const reversed = await query<{ sessionGitDiff: { fromRef: string; toRef: string } }>(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: String(toId),
      toCheckpointId: String(fromId),
    });
    expect(reversed.data!.sessionGitDiff).toMatchObject({ fromRef: 'to-sha', toRef: 'from-sha' });
    expect(controller.diffPayloads.at(-1)).toMatchObject({ fromRef: 'to-sha', toRef: 'from-sha' });

    const missing = await query(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: String(new mongoose.Types.ObjectId()),
    });
    expect(missing.errors?.[0]?.extensions?.code).toBe('CHECKPOINT_NOT_FOUND');
  });

  it('API-GDC7/8 暂存成功原子刷新 + 路径越界服务端先行拒绝', async () => {
    controller.statusResult = {
      ...controller.statusResult,
      staged: [{ path: 'src/a.ts', changeType: 'modified', binary: false, additions: 2, deletions: 1 }],
      unstaged: [],
      untracked: [],
    };
    const body = await query<{
      stageSessionGitFiles: {
        success: boolean;
        code: string | null;
        error: string | null;
        status: { totalCount: number };
      };
    }>(STAGE, { sessionId, paths: ['src/a.ts'], staged: true });
    expect(body.errors).toBeUndefined();
    expect(body.data!.stageSessionGitFiles.success).toBe(true);
    expect(body.data!.stageSessionGitFiles.code).toBeNull();
    expect(body.data!.stageSessionGitFiles.error).toBeNull();
    // 原子刷新：status = fake 的「操作后」回执（totalCount 1）
    expect(body.data!.stageSessionGitFiles.status.totalCount).toBe(1);
    expect(controller.stagePayloads[0]).toMatchObject({ paths: ['src/a.ts'], staged: true });

    const before = controller.stagePayloads.length;
    const invalid = await query<{ stageSessionGitFiles: { success: boolean; code: string; error: string } }>(
      STAGE,
      { sessionId, paths: ['../etc/passwd'], staged: true },
    );
    expect(invalid.errors).toBeUndefined();
    expect(invalid.data!.stageSessionGitFiles).toMatchObject({
      success: false,
      code: 'PATH_OUT_OF_BOUNDS',
      error: '文件路径不在当前会话运行目录内',
    });
    expect(controller.stagePayloads.length).toBe(before);

    const absolute = await query<{ stageSessionGitFiles: { success: boolean; code: string } }>(STAGE, {
      sessionId,
      paths: ['/abs/path'],
      staged: true,
    });
    expect(absolute.errors).toBeUndefined();
    expect(absolute.data!.stageSessionGitFiles).toMatchObject({
      success: false,
      code: 'PATH_OUT_OF_BOUNDS',
    });
    expect(controller.stagePayloads.length).toBe(before);

    // ③ 控制器侧回执 PATH_OUT_OF_BOUNDS 透传归一（realpath 边界复核）
    controller.stageResult = { success: false, code: 'PATH_OUT_OF_BOUNDS' };
    const ctrlRejected = await query<{
      stageSessionGitFiles: { success: boolean; code: string; error: string };
    }>(STAGE, { sessionId, paths: ['src/a.ts'], staged: false });
    controller.stageResult = { success: true };
    expect(ctrlRejected.errors).toBeUndefined();
    expect(ctrlRejected.data!.stageSessionGitFiles).toMatchObject({
      success: false,
      code: 'PATH_OUT_OF_BOUNDS',
      error: '文件路径不在当前会话运行目录内',
    });
  });

  it.skipIf(!MONGODB_URI)('API-GDC9/10 提交身份注入三态 + 空提交 payload 不抛错（需 MONGODB_URI）', async () => {    const settings = mongoose.connection.collection('user_commit_settings');
    await settings.deleteMany({ userId: user.userId });
    await settings.insertOne({
      userId: user.userId,
      tenantId: user.tenantId,
      committerType: 'custom',
      customName: 'Alice',
      customEmail: 'alice@example.com',
      commitWithBot: false,
      updatedAt: new Date(),
    });

    controller.commitResult = { success: true, commitHash: 'abc1234' };
    const committed = await query<{
      commitSessionChanges: { success: boolean; commitSha: string; status: { totalCount: number } };
    }>(COMMIT, { sessionId, message: 'feat: x', stageAll: false });
    expect(committed.errors).toBeUndefined();
    expect(committed.data!.commitSessionChanges.success).toBe(true);
    expect(committed.data!.commitSessionChanges.commitSha).toBe('abc1234');
    expect(committed.data!.commitSessionChanges.code).toBeNull();
    expect(committed.data!.commitSessionChanges.error).toBeNull();
    expect(controller.commitPayloads[0]).toMatchObject({
      message: 'feat: x',
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    });
    expect(controller.commitPayloads[0].committer).not.toHaveProperty('coAuthorName');

    // commitWithBot：注入 bot 身份缓存后逐字断言共同作者
    await settings.updateOne({ userId: user.userId }, { $set: { commitWithBot: true } });
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    await redis.set(
      'github:app-bot-identity',
      JSON.stringify({
        slug: 'zag-test-bot',
        botUserId: 424242,
        name: 'zag-test-bot[bot]',
        email: '424242+zag-test-bot[bot]@users.noreply.github.com',
      }),
      'EX',
      120,
    );
    controller.commitResult = { success: true, commitHash: 'def5678' };
    await query(COMMIT, { sessionId, message: 'feat: bot' });
    const botPayload = controller.commitPayloads.at(-1)!;
    const botCommitter = botPayload.committer as Record<string, unknown>;
    expect(botCommitter).toEqual({
      name: 'Alice',
      email: 'alice@example.com',
      coAuthorName: 'zag-test-bot[bot]',
      coAuthorEmail: '424242+zag-test-bot[bot]@users.noreply.github.com',
    });
    // 缺省 stageAll = true（存量「全量暂存后提交」语义）
    expect(botPayload).toMatchObject({ stageAll: true });
    await redis.del('github:app-bot-identity');
    await redis.quit();

    // UNSET：载荷不带 committer 字段
    await settings.deleteMany({ userId: user.userId });
    controller.commitResult = { success: true, commitHash: 'aaa1111' };
    await query(COMMIT, { sessionId, message: 'feat: unset' });
    expect(controller.commitPayloads.at(-1)).not.toHaveProperty('committer');

    controller.commitResult = { success: false, code: 'NOTHING_TO_COMMIT' };
    const empty = await query<{
      commitSessionChanges: { success: boolean; code: string; error: string; commitSha: string | null };
    }>(COMMIT, { sessionId, message: 'feat: x' });
    expect(empty.errors).toBeUndefined();
    expect(empty.data!.commitSessionChanges).toMatchObject({
      success: false,
      code: 'NOTHING_TO_COMMIT',
      error: '没有可提交的变更',
      commitSha: null,
    });
  });

  it.skipIf(!MODEL_BASE)('API-GDC11 AI 生成成功/402/网关失败三态 + BillingApiKey 零活跃残留（需 CLOUD_HOST_MODEL_BASE_URL）', async () => {
    expect(modelMock).toBeTruthy();
    const activeKeys = async (): Promise<number> => {
      if (!MONGODB_URI) return 0;
      return mongoose.connection.collection('billingapikeys').countDocuments({
        sessionId: new mongoose.Types.ObjectId(sessionId),
        status: 'active',
      });
    };

    modelVariant = 'success';
    const ok = await query<{
      generateSessionCommitMessage: { message: string; model: string | null; truncatedInput: boolean };
    }>(GENERATE_MESSAGE, { sessionId });
    expect(ok.errors).toBeUndefined();
    expect(ok.data!.generateSessionCommitMessage).toMatchObject({
      message: 'feat: mock',
      model: 'mock-commit-model',
    });
    expect(typeof ok.data!.generateSessionCommitMessage.truncatedInput).toBe('boolean');
    expect(await activeKeys()).toBe(0);

    modelVariant = '402';
    const insufficient = await query(GENERATE_MESSAGE, { sessionId });
    expect(insufficient.errors?.[0]?.extensions?.code).toBe('INSUFFICIENT_BALANCE');
    expect(insufficient.errors?.[0]?.message).toBe('模型余额不足，无法生成提交说明');
    expect(await activeKeys()).toBe(0);

    modelVariant = '500';
    const unavailable = await query(GENERATE_MESSAGE, { sessionId });
    expect(unavailable.errors?.[0]?.extensions?.code).toBe('MODEL_UNAVAILABLE');
    expect(unavailable.errors?.[0]?.message).toBe('AI 生成失败，请手写提交说明');
    expect(await activeKeys()).toBe(0);
  });

  it('API-GDC12~14 推送黄金路径 / 错误码逐字 / 无 force 字段', async () => {
    const ok = await query<{ pushSessionBranch: Record<string, unknown> }>(PUSH, { sessionId });
    expect(ok.errors).toBeUndefined();
    expect(ok.data!.pushSessionBranch).toMatchObject({
      success: true,
      branch: 'feat/x',
      remote: 'origin',
      ahead: 0,
      behind: 0,
    });
    expect(ok.data!.pushSessionBranch.code).toBeNull();
    expect(ok.data!.pushSessionBranch.error).toBeNull();
    expect(controller.pushPayloads[0]).toMatchObject({ path: workspacePath, setUpstream: true });

    controller.pushResult = { success: false, code: 'NOTHING_TO_PUSH' };
    const empty = await query<{ pushSessionBranch: { code: string; error: string } }>(PUSH, { sessionId });
    expect(empty.data!.pushSessionBranch).toMatchObject({
      code: 'NOTHING_TO_PUSH',
      error: '没有可推送的新提交',
    });

    controller.pushResult = { success: false, code: 'PUSH_REJECTED_NON_FAST_FORWARD' };
    const rejected = await query<{ pushSessionBranch: { success: boolean; code: string; error: string } }>(PUSH, {
      sessionId,
    });
    expect(rejected.data!.pushSessionBranch).toMatchObject({
      success: false,
      code: 'PUSH_REJECTED_NON_FAST_FORWARD',
      error: '远端有新提交，请先拉取整合后重试',
    });

    controller.pushResult = { success: false, code: 'PUSH_DEFAULT_BRANCH_BLOCKED' };
    const blocked = await query<{ pushSessionBranch: { code: string; error: string } }>(PUSH, { sessionId });
    expect(blocked.data!.pushSessionBranch).toMatchObject({
      code: 'PUSH_DEFAULT_BRANCH_BLOCKED',
      error: '默认分支禁止强推',
    });
    for (const payload of controller.pushPayloads) {
      expect(payload).not.toHaveProperty('force');
      expect(JSON.stringify(payload)).not.toContain('--force');
    }
  });

  it.skipIf(!GITHUB_API_BASE || !MONGODB_URI)(
    'API-GDC15~17 PR 状态口径 / App REST 创建 / 幂等 view-or-create（需 GITHUB_API_BASE + MONGODB_URI）',
    async () => {
      expect(githubMock).toBeTruthy();
      await seedGithubRepo();
    controller.statusResult = {
      ...controller.statusResult,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 0,
      hasUpstream: true,
      hasRemoteBranch: true,
      originUrl: 'https://github.com/Owner/Repo.git',
    };
    githubMock.pullRequests.length = 0;

    // 15① open PR 优先
    githubMock.seedPullRequest({
      number: 101,
      headBranch: 'feat/x',
      baseBranch: 'main',
      title: 'open pr',
      state: 'open',
    });
    const open = await query<{ sessionPullRequest: Record<string, unknown> }>(PULL_REQUEST, { sessionId });
    expect(open.errors).toBeUndefined();
    expect(open.data!.sessionPullRequest).toMatchObject({
      number: 101,
      state: 'open',
      source: 'github_app',
    });

    // 15② 无 open 时取最近 closed/merged
    githubMock.pullRequests.length = 0;
    githubMock.seedPullRequest({
      number: 102,
      headBranch: 'feat/x',
      baseBranch: 'main',
      title: 'closed pr',
      state: 'closed',
    });
    const closed = await query<{ sessionPullRequest: { number: number; state: string } }>(PULL_REQUEST, {
      sessionId,
    });
    expect(closed.data!.sessionPullRequest).toMatchObject({ number: 102, state: 'closed' });

    // 15③ 无 PR → null
    githubMock.pullRequests.length = 0;
    const none = await query<{ sessionPullRequest: unknown }>(PULL_REQUEST, { sessionId });
    expect(none.data!.sessionPullRequest).toBeNull();

    // 16 App REST 创建：POST /repos/owner/repo/pulls
    githubMock.calls.length = 0;
    const created = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { number: number; source: string } };
    }>(CREATE_PR, { sessionId, title: 'feat: x', body: 'body', baseBranch: 'main', draft: true });
    expect(created.errors).toBeUndefined();
    expect(created.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: true,
      pullRequest: { source: 'github_app' },
    });
    const post = githubMock.calls.find((call) => call.method === 'POST' && call.path.endsWith('/pulls'));
    expect(post).toBeTruthy();
    expect(post!.path).toBe('/repos/owner/repo/pulls');
    expect(post!.body).toMatchObject({ title: 'feat: x', body: 'body', base: 'main', head: 'feat/x', draft: true });

    // 17 幂等：已有 open PR → 零 POST、created=false
    githubMock.pullRequests.length = 0;
    githubMock.seedPullRequest({
      number: 103,
      headBranch: 'feat/x',
      baseBranch: 'main',
      title: 'existing',
      state: 'open',
    });
    githubMock.calls.length = 0;
    const idempotent = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { number: number } };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(idempotent.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: false,
      pullRequest: { number: 103 },
    });
    expect(githubMock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/pulls'))).toBe(false);

    // 17 对照 + 17b：closed/merged 历史 PR 不阻断新建；首次创建后连续第二次命中幂等
    githubMock.pullRequests.length = 0;
    githubMock.seedPullRequest({
      number: 104,
      headBranch: 'feat/x',
      baseBranch: 'main',
      title: 'closed history',
      state: 'closed',
    });
    githubMock.calls.length = 0;
    const recreated = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { state: string } };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(recreated.data!.createSessionPullRequest).toMatchObject({ success: true, created: true });
    expect(githubMock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/pulls'))).toBe(true);

    githubMock.calls.length = 0;
    const second = await query<{
      createSessionPullRequest: { success: boolean; created: boolean };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(second.data!.createSessionPullRequest).toMatchObject({ success: true, created: false });
    expect(githubMock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/pulls'))).toBe(false);

    // 16 origin 多形态归一：https / SSH / 大小写 + .git 后缀命中同一 repo
    for (const originUrl of [
      'https://github.com/owner/repo',
      'git@github.com:owner/repo.git',
      'https://github.com/Owner/Repo.git',
    ]) {
      controller.statusResult = { ...controller.statusResult, originUrl };
      githubMock.pullRequests.length = 0;
      githubMock.calls.length = 0;
      const body = await query<{ createSessionPullRequest: { created: boolean; pullRequest: { source: string } } }>(
        CREATE_PR,
        { sessionId, title: 'feat: x' },
      );
      expect(body.errors, originUrl).toBeUndefined();
      expect(body.data!.createSessionPullRequest).toMatchObject({ created: true, pullRequest: { source: 'github_app' } });
      const call = githubMock.calls.find((entry) => entry.method === 'POST' && entry.path.endsWith('/pulls'));
      expect(call, originUrl).toBeTruthy();
      expect(call!.path, originUrl).toBe('/repos/owner/repo/pulls');
    }

    // 16 授权快照未命中（未授权仓库）→ 不投递 App POST，回退 gh 通道
    controller.statusResult = { ...controller.statusResult, originUrl: 'https://github.com/owner/other.git' };
    controller.prResult = {
      success: true,
      number: 43,
      url: 'https://github.com/owner/other/pull/43',
      existed: false,
    };
    githubMock.calls.length = 0;
    const unauthorized = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { source: string } };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(unauthorized.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: true,
      pullRequest: { source: 'gh_cli' },
    });
    expect(githubMock.calls.some((call) => call.method === 'POST' && call.path.endsWith('/pulls'))).toBe(false);
    expect(controller.prPayloads.at(-1)).toMatchObject({ action: 'create', title: 'feat: x' });
    },
    60_000,
  );

  it('API-GDC18 PR 前置边界三码（校验先行，零 git:pr 调用）', async () => {
    const before = controller.prPayloads.length;
    controller.statusResult = { ...controller.statusResult, currentBranch: 'main', baseBranch: 'main' };
    const equals = await query<{ createSessionPullRequest: { code: string; error: string } }>(CREATE_PR, {
      sessionId,
      title: 'feat: x',
    });
    expect(equals.data!.createSessionPullRequest).toMatchObject({
      code: 'PR_HEAD_EQUALS_BASE',
      error: '当前分支与目标分支相同，无法创建 PR',
    });

    controller.statusResult = { ...controller.statusResult, currentBranch: null, baseBranch: 'main' };
    const detached = await query<{ createSessionPullRequest: { code: string; error: string } }>(CREATE_PR, {
      sessionId,
      title: 'feat: x',
    });
    expect(detached.data!.createSessionPullRequest).toMatchObject({
      code: 'PR_DETACHED_HEAD',
      error: '当前处于分离头状态，请先切换到分支',
    });

    controller.statusResult = {
      ...controller.statusResult,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 2,
      hasUpstream: false,
      hasRemoteBranch: false,
    };
    const notPushed = await query<{ createSessionPullRequest: { code: string; error: string } }>(CREATE_PR, {
      sessionId,
      title: 'feat: x',
    });
    expect(notPushed.data!.createSessionPullRequest).toMatchObject({
      code: 'PR_HEAD_NOT_PUSHED',
      error: '当前分支尚未推送到远端，请先推送后再创建 PR',
    });
    expect(controller.prPayloads.length).toBe(before);
  });

  it('API-GDC19 gh 回退创建 PR（无 App 绑定）', async () => {
    controller.statusResult = {
      ...controller.statusResult,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 0,
      hasUpstream: true,
      originUrl: null,
    };
    controller.prResult = {
      success: true,
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      existed: false,
    };
    const body = await query<{
      createSessionPullRequest: {
        success: boolean;
        created: boolean;
        pullRequest: { number: number; source: string };
      };
    }>(CREATE_PR, { sessionId, title: 'feat: x', body: 'body', baseBranch: 'main' });
    expect(body.errors).toBeUndefined();
    expect(body.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: true,
      pullRequest: { number: 42, source: 'gh_cli' },
    });
    expect(controller.prPayloads.at(-1)).toMatchObject({
      action: 'create',
      title: 'feat: x',
      body: 'body',
      baseBranch: 'main',
    });

    // 幂等：view 命中 open → created:false，且不再 create
    controller.prViewResult = {
      success: true,
      number: 55,
      url: 'https://github.com/owner/repo/pull/55',
      title: 'existing open',
      state: 'OPEN',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
      existed: true,
    };
    const createCallsBefore = controller.prPayloads.filter((payload) => payload.action === 'create').length;
    const reused = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { number: number } };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(reused.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: false,
      pullRequest: { number: 55 },
    });
    expect(controller.prPayloads.filter((payload) => payload.action === 'create').length).toBe(createCallsBefore);

    // closed 命中不阻断创建
    controller.prViewResult = {
      ...controller.prViewResult,
      number: 56,
      state: 'CLOSED',
    };
    controller.prResult = {
      success: true,
      number: 57,
      url: 'https://github.com/owner/repo/pull/57',
      existed: false,
    };
    const recreated = await query<{
      createSessionPullRequest: { success: boolean; created: boolean; pullRequest: { number: number } };
    }>(CREATE_PR, { sessionId, title: 'feat: x' });
    expect(recreated.data!.createSessionPullRequest).toMatchObject({
      success: true,
      created: true,
      pullRequest: { number: 57 },
    });

    // view：gh pr view 事实逐字（title/state/draft/base/head）
    controller.prViewResult = {
      success: true,
      number: 7,
      url: 'https://github.com/owner/repo/pull/7',
      title: 'merged pr',
      state: 'MERGED',
      draft: true,
      baseBranch: 'main',
      headBranch: 'feat/x',
      existed: true,
    };
    const view = await query<{ sessionPullRequest: Record<string, unknown> }>(PULL_REQUEST, { sessionId });
    expect(view.errors).toBeUndefined();
    expect(view.data!.sessionPullRequest).toMatchObject({
      number: 7,
      title: 'merged pr',
      state: 'merged',
      draft: true,
      baseBranch: 'main',
      headBranch: 'feat/x',
      source: 'gh_cli',
    });

    // 双通道均失败 → GH_UNAVAILABLE payload
    controller.prResult = { success: false, existed: false, code: 'GH_UNAVAILABLE' };
    const unavailable = await query<{ createSessionPullRequest: { success: boolean; code: string; error: string } }>(
      CREATE_PR,
      { sessionId, title: 'feat: x' },
    );
    expect(unavailable.errors).toBeUndefined();
    expect(unavailable.data!.createSessionPullRequest).toMatchObject({
      success: false,
      code: 'GH_UNAVAILABLE',
      error: '当前环境不支持创建/查看 PR',
    });
  }, 60_000);

  it('API-GDC6 截断/二进制/失败统一口径', async () => {
    controller.diffResult = {
      files: [
        {
          path: 'img.png',
          changeType: 'modified',
          binary: true,
          additions: null,
          deletions: null,
        },
      ],
      truncated: true,
      sizeBytes: 600_000,
      patch: '',
    };
    const truncated = await query<{ sessionGitDiff: { truncated: boolean; sizeBytes: number; files: FakeGitFileEntry[] } }>(
      SESSION_GIT_DIFF,
      { sessionId, scope: 'WORKING_TREE', filePath: 'img.png' },
    );
    expect(truncated.errors).toBeUndefined();
    expect(truncated.data!.sessionGitDiff.truncated).toBe(true);
    expect(truncated.data!.sessionGitDiff.sizeBytes).toBe(600_000);
    expect(truncated.data!.sessionGitDiff.files[0]).toMatchObject({
      binary: true,
      additions: null,
      deletions: null,
    });

    controller.diffResult = { files: [], truncated: false, sizeBytes: 0, code: 'DIFF_UNAVAILABLE' };
    const failed = await query(SESSION_GIT_DIFF, { sessionId, scope: 'WORKING_TREE' });
    expect(failed.errors?.[0]?.extensions?.code).toBe('DIFF_UNAVAILABLE');
    expect(failed.errors?.[0]?.message).toBe('差异获取失败，请稍后重试');

    // ③ 控制器不应答（30×1s 轮询耗尽）→ 统一 DIFF_UNAVAILABLE
    controller.silentDiff = true;
    const timeout = await query(SESSION_GIT_DIFF, { sessionId, scope: 'WORKING_TREE' });
    controller.silentDiff = false;
    expect(timeout.errors?.[0]?.extensions?.code).toBe('DIFF_UNAVAILABLE');
  }, 40_000);

  it('API-GDC20 归属守卫：他人会话全部 Query/Mutation 拒绝', async () => {
    const calls = await Promise.all([
      query(SESSION_GIT_STATUS, { sessionId }, otherUser.token),
      query(SESSION_GIT_DIFF, { sessionId, scope: 'WORKING_TREE' }, otherUser.token),
      query(PULL_REQUEST, { sessionId }, otherUser.token),
      query(STAGE, { sessionId, paths: ['a.ts'], staged: true }, otherUser.token),
      query(COMMIT, { sessionId, message: 'feat: x' }, otherUser.token),
      query(PUSH, { sessionId }, otherUser.token),
      query(CREATE_PR, { sessionId, title: 'feat: x' }, otherUser.token),
      query(GENERATE_MESSAGE, { sessionId }, otherUser.token),
    ]);
    for (const body of calls) {
      expect(body.errors?.[0]?.message).toBe('Session not found');
    }
  });

  it('API-GDC20 守卫矩阵：只读会话写拒绝、读放行；共享仓库写拒绝', async () => {
    // 只读：直接插入会话（当前工作区可见）+ 指向不存在的 controllerWorkspace → WORKSPACE_MISSING
    const primary = await mongoose.connection
      .collection('sessions')
      .findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    const readOnlySession = new mongoose.Types.ObjectId();
    await mongoose.connection.collection('sessions').insertOne({
      _id: readOnlySession,
      userId: primary?.userId,
      tenantId: primary?.tenantId,
      workspaceId: primary?.workspaceId,
      controllerId: primary?.controllerId,
      controllerName: 'fake',
      controllerWorkspaceId: new mongoose.Types.ObjectId(),
      acpServerType: 'opencode',
      status: 'idling',
      title: 'readonly',
      cwd: primary?.cwd,
      worktreePath: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const read = await query(SESSION_GIT_STATUS, { sessionId: String(readOnlySession) });
    expect(read.errors).toBeUndefined();
    const write = await query(STAGE, { sessionId: String(readOnlySession), paths: ['a.ts'], staged: true });
    expect(write.errors?.[0]?.message).toBe('session is ended');
    const ai = await query(GENERATE_MESSAGE, { sessionId: String(readOnlySession) });
    expect(ai.errors?.[0]?.message).toBe('session is ended');
    await mongoose.connection.collection('sessions').deleteOne({ _id: readOnlySession });

    // 共享仓库：直接插入同工作区活跃会话（避免 ACP 启动等待），写操作拒绝
    const siblingId = new mongoose.Types.ObjectId();
    const primarySession = await mongoose.connection
      .collection('sessions')
      .findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    await mongoose.connection.collection('sessions').insertOne({
      _id: siblingId,
      userId: primarySession?.userId,
      tenantId: primarySession?.tenantId,
      workspaceId: primarySession?.workspaceId,
      controllerId: primarySession?.controllerId,
      controllerName: 'fake',
      acpServerType: 'opencode',
      status: 'idling',
      title: 'sibling',
      cwd: workspacePath,
      worktreePath: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const shared = await query<{ stageSessionGitFiles: { success: boolean; code: string; error: string } }>(
      STAGE,
      { sessionId, paths: ['a.ts'], staged: true },
    );
    expect(shared.errors).toBeUndefined();
    expect(shared.data!.stageSessionGitFiles).toMatchObject({
      success: false,
      code: 'WORKSPACE_SHARED',
      error: '当前工作目录正被其他活跃会话共享，无法执行写操作',
    });
    await mongoose.connection.collection('sessions').deleteOne({ _id: siblingId });
  }, 60_000);

  it('API-GDC21 Worktree 会话删除清理链路：git:status 非 clean → git:commit 清理文案零回归', async () => {
    const cleanupWorkspace = await createWorkspace(user.token, `/tmp/gdc-clean-${Date.now()}`);
    const cleanup = await createWorktreeSession(cleanupWorkspace, user.token);
    expect(cleanup.worktreePath).toBeTruthy();
    // 对照 Worktree 会话正常放行写操作（共享仓库判定不误伤）
    const staged = await query<{ stageSessionGitFiles: { success: boolean } }>(STAGE, {
      sessionId: cleanup.id,
      paths: ['a.ts'],
      staged: true,
    });
    expect(staged.errors).toBeUndefined();
    expect(staged.data!.stageSessionGitFiles.success).toBe(true);
    controller.statusResult = {
      ...controller.statusResult,
      isClean: false,
      staged: [],
      unstaged: [{ path: 'a.ts', changeType: 'modified', binary: false }],
      untracked: [],
    };
    controller.commitResult = { success: true, commitHash: 'clean123' };

    const deleted = await query<{ deleteSession: boolean }>(DELETE_SESSION, { id: cleanup.id });
    expect(deleted.errors).toBeUndefined();
    expect(
      controller.statusPayloads.some((payload) => payload.path === cleanup.worktreePath),
    ).toBe(true);
    const cleanupCommit = controller.commitPayloads.find(
      (payload) => payload.message === 'chore: workspace cleanup code stash',
    );
    expect(cleanupCommit).toBeTruthy();
    expect(cleanupCommit).toMatchObject({ path: cleanup.worktreePath });
    expect(cleanupCommit).not.toHaveProperty('stageAll', false);

    // 对照：clean 工作区不产生清理提交
    const cleanWorkspace = await createWorkspace(user.token, `/tmp/gdc-clean2-${Date.now()}`);
    const clean = await createWorktreeSession(cleanWorkspace, user.token);
    controller.statusResult = { ...controller.statusResult, isClean: true, staged: [], unstaged: [], untracked: [] };
    const commitCountBefore = controller.commitPayloads.length;
    await query(DELETE_SESSION, { id: clean.id });
    expect(controller.commitPayloads.length).toBe(commitCountBefore);
  }, 90_000);

  it('API-GDC22 参数校验走 payload（success:false + code/error），零 fake 调用', async () => {
    const before = {
      stage: controller.stagePayloads.length,
      commit: controller.commitPayloads.length,
      pr: controller.prPayloads.length,
    };
    const emptyMessage = await query<{ commitSessionChanges: { success: boolean; code: string; error: string } }>(
      COMMIT,
      {
        sessionId,
        message: '',
      },
    );
    expect(emptyMessage.errors).toBeUndefined();
    expect(emptyMessage.data!.commitSessionChanges).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
      error: 'message must be 1-5000 characters',
    });
    const emptyPaths = await query<{
      stageSessionGitFiles: { success: boolean; code: string; error: string };
    }>(STAGE, {
      sessionId,
      paths: [],
      staged: true,
    });
    expect(emptyPaths.errors).toBeUndefined();
    expect(emptyPaths.data!.stageSessionGitFiles).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
      error: 'paths must not be empty',
    });
    const longTitle = await query<{
      createSessionPullRequest: { success: boolean; code: string; error: string };
    }>(CREATE_PR, {
      sessionId,
      title: 'x'.repeat(300),
    });
    expect(longTitle.errors).toBeUndefined();
    expect(longTitle.data!.createSessionPullRequest).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
      error: 'title must be 1-256 characters',
    });
    expect(controller.stagePayloads.length).toBe(before.stage);
    expect(controller.commitPayloads.length).toBe(before.commit);
    expect(controller.prPayloads.length).toBe(before.pr);

    const invalidPath = await query(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'WORKING_TREE',
      filePath: '../etc/passwd',
    });
    expect(invalidPath.errors?.[0]?.extensions?.code).toBe('PATH_OUT_OF_BOUNDS');
    expect(invalidPath.errors?.[0]?.message).toBe('文件路径不在当前会话运行目录内');
  });
});
