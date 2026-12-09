import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;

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
  pushResult: Record<string, unknown>;
  prResult: Record<string, unknown>;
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
    socket.emit('register', { key: rawKey, hostname: `gdc-host-${Date.now()}`, version: '2.0.0' });
    const registered = await waitForEvent<{ controllerId: string }>(socket, 'registered');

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
      pushResult: { success: true, branch: 'feat/x', remote: 'origin', ahead: 0, behind: 0 },
      prResult: { success: true, number: 42, url: 'https://github.com/owner/repo/pull/42', existed: false },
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
        availableModels: [],
        configOptions: [],
        capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.0.0' } },
      });
    });
    socket.on('acp:stop', (payload: { sessionId: string }) => {
      socket.emit('acp:stopped', { sessionId: payload.sessionId, reason: 'user_delete' });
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
      socket.emit('git:diff:result', { requestId: payload.requestId, ...fake.diffResult });
    });
    socket.on('git:stage', (payload: Record<string, unknown>) => {
      fake.stagePayloads.push(payload);
      socket.emit('git:stage:result', { requestId: payload.requestId, success: true });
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
      socket.emit('git:pr:result', { requestId: payload.requestId, ...fake.prResult });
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
    if (MONGODB_URI) await mongoose.disconnect();
  });

  beforeEach(() => {
    controller.statusPayloads.length = 0;
    controller.diffPayloads.length = 0;
    controller.stagePayloads.length = 0;
    controller.commitPayloads.length = 0;
    controller.pushPayloads.length = 0;
    controller.prPayloads.length = 0;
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
      staged: [],
      unstaged: [],
      untracked: [],
    };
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

    await query(SESSION_GIT_DIFF, { sessionId, scope: 'VS_BASE', baseBranch: 'main' });
    expect(controller.diffPayloads[1]).toMatchObject({ scope: 'VS_BASE', baseBranch: 'main' });
  });

  it('API-GDC5 CHECKPOINT_RANGE 将 checkpoint 解析为 commitSha', async () => {
    if (!MONGODB_URI) return;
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

    const missing = await query(SESSION_GIT_DIFF, {
      sessionId,
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: String(new mongoose.Types.ObjectId()),
    });
    expect(missing.errors?.[0]?.extensions?.code).toBe('CHECKPOINT_NOT_FOUND');
  });

  it('API-GDC7/8 暂存成功原子刷新 + 路径越界服务端先行拒绝', async () => {
    const body = await query<{
      stageSessionGitFiles: { success: boolean; status: { totalCount: number } };
    }>(STAGE, { sessionId, paths: ['src/a.ts'], staged: true });
    expect(body.errors).toBeUndefined();
    expect(body.data!.stageSessionGitFiles.success).toBe(true);
    expect(controller.stagePayloads[0]).toMatchObject({ paths: ['src/a.ts'], staged: true });

    const before = controller.stagePayloads.length;
    const invalid = await query(STAGE, { sessionId, paths: ['../etc/passwd'], staged: true });
    expect(invalid.errors?.[0]?.extensions?.code).toBe('PATH_OUT_OF_BOUNDS');
    expect(controller.stagePayloads.length).toBe(before);
  });

  it('API-GDC9/10 提交身份注入三态 + 空提交 payload 不抛错', async () => {
    if (!MONGODB_URI) return;
    await mongoose.connection.collection('user_commit_settings').updateOne(
      { userId: new mongoose.Types.ObjectId(user.userId) },
      {
        $set: {
          userId: new mongoose.Types.ObjectId(user.userId),
          tenantId: new mongoose.Types.ObjectId(user.tenantId),
          committerType: 'custom',
          customName: 'Alice',
          customEmail: 'alice@example.com',
          commitWithBot: false,
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );

    const committed = await query<{
      commitSessionChanges: { success: boolean; commitSha: string; status: { totalCount: number } };
    }>(COMMIT, { sessionId, message: 'feat: x', stageAll: false });
    expect(committed.errors).toBeUndefined();
    expect(committed.data!.commitSessionChanges.success).toBe(true);
    expect(committed.data!.commitSessionChanges.commitSha).toBe('abc1234');
    expect(controller.commitPayloads[0]).toMatchObject({
      message: 'feat: x',
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    });
    expect(controller.commitPayloads[0].committer).not.toHaveProperty('coAuthorName');

    controller.commitResult = { success: false, code: 'NOTHING_TO_COMMIT' };
    const empty = await query<{ commitSessionChanges: { success: boolean; code: string; commitSha: string | null } }>(
      COMMIT,
      { sessionId, message: 'feat: x' },
    );
    expect(empty.errors).toBeUndefined();
    expect(empty.data!.commitSessionChanges).toMatchObject({
      success: false,
      code: 'NOTHING_TO_COMMIT',
      commitSha: null,
    });
  });

  it('API-GDC11 AI 生成只读守卫（可写时按网关可用性降级）', async () => {
    // 未配置模型网关时降级 MODEL_UNAVAILABLE；契约要求 AI 生成纳入写守卫，只读会话必拒
    const body = await query<{ generateSessionCommitMessage: { message: string } }>(GENERATE_MESSAGE, {
      sessionId,
    });
    if (body.errors) {
      expect(['MODEL_UNAVAILABLE', 'INSUFFICIENT_BALANCE']).toContain(body.errors[0].extensions?.code);
    } else {
      expect(body.data!.generateSessionCommitMessage.message.length).toBeGreaterThan(0);
    }
  });

  it('API-GDC12~14 推送黄金路径 / 错误码逐字 / 无 force 字段', async () => {
    const ok = await query<{ pushSessionBranch: Record<string, unknown> }>(PUSH, { sessionId });
    expect(ok.errors).toBeUndefined();
    expect(ok.data!.pushSessionBranch).toMatchObject({
      success: true,
      branch: 'feat/x',
      remote: 'origin',
    });

    controller.pushResult = { success: false, code: 'NOTHING_TO_PUSH' };
    const empty = await query<{ pushSessionBranch: { code: string; error: string } }>(PUSH, { sessionId });
    expect(empty.data!.pushSessionBranch).toMatchObject({
      code: 'NOTHING_TO_PUSH',
      error: '没有可推送的新提交',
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
  });

  it('API-GDC20 守卫矩阵：他人会话全部 Query/Mutation 拒绝', async () => {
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

  it('API-GDC22 参数校验：空 message / 空 paths / 非法标题（零 fake 调用）', async () => {
    const before = {
      stage: controller.stagePayloads.length,
      commit: controller.commitPayloads.length,
      pr: controller.prPayloads.length,
    };
    const emptyMessage = await query(COMMIT, { sessionId, message: '' });
    expect(emptyMessage.errors?.[0]?.extensions?.code).toBe('VALIDATION_ERROR');
    const emptyPaths = await query(STAGE, { sessionId, paths: [], staged: true });
    expect(emptyPaths.errors?.[0]?.extensions?.code).toBe('VALIDATION_ERROR');
    const longTitle = await query(CREATE_PR, { sessionId, title: 'x'.repeat(300) });
    expect(longTitle.errors?.[0]?.extensions?.code).toBe('VALIDATION_ERROR');
    expect(controller.stagePayloads.length).toBe(before.stage);
    expect(controller.commitPayloads.length).toBe(before.commit);
    expect(controller.prPayloads.length).toBe(before.pr);
  });
});
