/**
 * 应用内 GitHub Issue / PR 面板 API 集成测试底座（API-GH1~24）。
 *
 * 复用 workflow-resource-scope-support（真实 controller-api fake controller / GraphQL / Mongo / Redis）
 * 与 support/front-users；扩展：
 * - 进程内 mock GitHub Tracker 路由/夹具（mock-github-server）
 * - githubaccounts/githubinstallations/cloud_host_github_bindings 白名单直插夹具
 * - fake controller `git:status` / `git:pr` / `github:tracker` 应答器与 `acp:start` 手工就绪
 * - 共享协议 fixture（contracts/fixtures/github-tracker-protocol.json）解引用
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { startMockGitHubServer, type MockGitHubServer } from '../mock-github-server.js';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  API_URL,
  CONTROLLER_API_URL,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  oid,
  createWorkspace,
  registerFakeController,
  setSessionStatus,
  setControllerStatus,
  readSessionDoc,
  querySession,
  waitSessionIdling,
  createTeamWorkspaceFixture,
  addTeamMember,
  getRedis,
  deleteRedisKey,
  closeMongo,
  closeRedis,
  createFrontUser as createUserFromSupport,
  type FakeController,
  type FakeControllerOptions,
} from './workflow-resource-scope-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  oid,
  createWorkspace,
  setSessionStatus,
  setControllerStatus,
  readSessionDoc,
  querySession,
  waitSessionIdling,
  createTeamWorkspaceFixture,
  addTeamMember,
  getRedis,
  deleteRedisKey,
  closeMongo,
  closeRedis,
  createUserFromSupport,
  type FakeController,
  type FakeControllerOptions,
  type FrontUser,
};

export const HAS_SUITE_ENV = Boolean(process.env.API_URL && process.env.CONTROLLER_API_URL && process.env.INTERNAL_API_TOKEN);
export const HAS_GITHUB_MOCK = Boolean(process.env.GITHUB_API_BASE);
export const HAS_APP_SIGNING = Boolean(process.env.GITHUB_APP_PRIVATE_KEY && process.env.GITHUB_API_BASE);

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/github-tracker-protocol.json',
);
const rawFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as Record<string, any>;

function resolveFixtureRefs(value: unknown, root: Record<string, any>): unknown {
  if (typeof value === 'string') {
    const referenced = root[value];
    if (referenced && typeof referenced === 'object' && !Array.isArray(referenced)) {
      return resolveFixtureRefs(referenced, root);
    }
    if (Array.isArray(referenced)) {
      return resolveFixtureRefs(referenced, root);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => resolveFixtureRefs(entry, root));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = resolveFixtureRefs(entry, root);
    }
    return out;
  }
  return value;
}

export const TRACKER_PROTOCOL_FIXTURE = resolveFixtureRefs(rawFixture, rawFixture) as Record<string, any>;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function defaultTrackerResult(action: string): Record<string, any> | null {
  const fixtureResults = TRACKER_PROTOCOL_FIXTURE.results as Record<string, any>;
  const result = fixtureResults[action];
  return result ? clone(result) : null;
}

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

export const WORKING_DIRECTORY_GITHUB_REPO = `
  query WorkingDirectoryGitHubRepo($controllerId: ID!, $workingDirectoryId: ID!) {
    workingDirectoryGitHubRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) {
      repoFullName source canBrowse code
    }
  }
`;

const ISSUE_SUMMARY_FIELDS = `
  id repoFullName number title state authorLogin authorAvatarUrl
  labels { name color description } commentCount createdAt updatedAt url
`;

export const REPO_ISSUES = `
  query RepoIssues(
    $repoFullName: String!, $state: RepoListState, $labels: [String!], $page: Int, $perPage: Int,
    $refresh: Boolean, $controllerId: ID, $workingDirectoryId: ID
  ) {
    repoIssues(
      repoFullName: $repoFullName, state: $state, labels: $labels, page: $page, perPage: $perPage,
      refresh: $refresh, controllerId: $controllerId, workingDirectoryId: $workingDirectoryId
    ) {
      items { ${ISSUE_SUMMARY_FIELDS} }
      page perPage hasMore source fetchedAt
    }
  }
`;

export const REPO_LABELS = `
  query RepoLabels(
    $repoFullName: String!, $refresh: Boolean = false,
    $controllerId: ID, $workingDirectoryId: ID
  ) {
    repoLabels(
      repoFullName: $repoFullName, refresh: $refresh,
      controllerId: $controllerId, workingDirectoryId: $workingDirectoryId
    ) {
      items { name color description }
      source fetchedAt truncated
    }
  }
`;

export interface RepoLabelsQueryInput {
  repoFullName: string;
  refresh?: boolean;
  controllerId?: string;
  workingDirectoryId?: string;
}

export async function queryRepoLabels(
  input: RepoLabelsQueryInput,
  userOrToken: FrontUser | string,
  headers?: Record<string, string>,
): Promise<{ data?: { repoLabels?: any }; errors?: Array<{ message: string; extensions?: Record<string, any> }> }> {
  const token = typeof userOrToken === 'string' ? userOrToken : userOrToken.token;
  return gqlRaw(REPO_LABELS, { ...input }, token, headers);
}

export const REPO_ISSUE_DETAIL = `
  query RepoIssueDetail(
    $repoFullName: String!, $number: Int!, $refresh: Boolean,
    $controllerId: ID, $workingDirectoryId: ID
  ) {
    repoIssueDetail(
      repoFullName: $repoFullName, number: $number, refresh: $refresh,
      controllerId: $controllerId, workingDirectoryId: $workingDirectoryId
    ) {
      repoFullName source fetchedAt
      issue { ${ISSUE_SUMMARY_FIELDS} }
      body
      comments { id authorLogin authorAvatarUrl body createdAt updatedAt url }
      commentsTruncated
    }
  }
`;

const PULL_SUMMARY_FIELDS = `
  id repoFullName number title state draft authorLogin authorAvatarUrl
  headBranch baseBranch createdAt updatedAt url
`;

export const REPO_PULL_REQUESTS = `
  query RepoPullRequests(
    $repoFullName: String!, $state: RepoListState, $page: Int, $perPage: Int,
    $refresh: Boolean, $controllerId: ID, $workingDirectoryId: ID
  ) {
    repoPullRequests(
      repoFullName: $repoFullName, state: $state, page: $page, perPage: $perPage,
      refresh: $refresh, controllerId: $controllerId, workingDirectoryId: $workingDirectoryId
    ) {
      items { ${PULL_SUMMARY_FIELDS} }
      page perPage hasMore source fetchedAt
    }
  }
`;

export const REPO_PULL_REQUEST_DETAIL = `
  query RepoPullRequestDetail(
    $repoFullName: String!, $number: Int!, $refresh: Boolean,
    $controllerId: ID, $workingDirectoryId: ID
  ) {
    repoPullRequestDetail(
      repoFullName: $repoFullName, number: $number, refresh: $refresh,
      controllerId: $controllerId, workingDirectoryId: $workingDirectoryId
    ) {
      repoFullName source fetchedAt
      pullRequest { ${PULL_SUMMARY_FIELDS} }
      body additions deletions changedFiles commits
      comments { id authorLogin authorAvatarUrl body createdAt updatedAt url }
      reviewThreads {
        id path line side diffHunk body authorLogin isResolved isOutdated url
        comments { id authorLogin authorAvatarUrl body createdAt url }
      }
      checkRuns {
        id name status conclusion summary failureExcerpt url startedAt completedAt
      }
      reviewThreadsTruncated checkRunsTruncated
    }
  }
`;

const PULL_REQUEST_DETAIL_FIELDS = `
  repoFullName source fetchedAt
  pullRequest { ${PULL_SUMMARY_FIELDS} }
  body additions deletions changedFiles commits
  comments { id authorLogin authorAvatarUrl body createdAt updatedAt url }
  reviewThreads {
    id path line side diffHunk body authorLogin isResolved isOutdated url
    comments { id authorLogin authorAvatarUrl body createdAt url }
  }
  checkRuns { id name status conclusion summary failureExcerpt url startedAt completedAt }
  reviewThreadsTruncated checkRunsTruncated
`;

export const SESSION_PULL_REQUEST_DETAILS = `
  query SessionPullRequestDetails($sessionId: ID!) {
    sessionPullRequestDetails(sessionId: $sessionId) {
      ${PULL_REQUEST_DETAIL_FIELDS}
    }
  }
`;

export const CREATE_SESSION_FROM_ISSUE = `
  mutation CreateSessionFromIssue($input: CreateSessionFromIssueInput!) {
    createSessionFromIssue(input: $input) {
      session { id status controllerId cwd worktreePath worktreeBranch workingDirectoryId }
      queuedPrompt { id sessionId content mode status }
      contextAccepted code error
    }
  }
`;

export const DISPATCH_PR_FEEDBACK_TO_SESSION = `
  mutation DispatchPrFeedbackToSession($sessionId: ID!, $input: DispatchPrFeedbackInput!) {
    dispatchPrFeedbackToSession(sessionId: $sessionId, input: $input) {
      id sessionId content mode status error createdAt updatedAt
    }
  }
`;

export const CREATE_SESSION_WITH_PAYLOAD = `
  mutation CreateSessionCompat($input: CreateSessionInput!) {
    createSession(input: $input) {
      session { id status controllerId cwd }
      queuedPrompt { id mode status }
      contextAccepted code error
    }
  }
`;

export const FORK_SESSION_COMPAT = `
  mutation ForkSessionCompat($input: ForkSessionInput!) {
    forkSession(input: $input) {
      session { id status }
    }
  }
`;

export const CREATE_SESSION_LEGACY_SELECT = `
  mutation CreateSessionLegacySelect($input: CreateSessionInput!) {
    createSession(input: $input) {
      session { id status }
    }
  }
`;

export const HANDOFF_SESSION_COMPAT = `
  mutation HandoffSessionCompat($input: HandoffSessionInput!) {
    handoffSession(input: $input) {
      session { id status }
      queuedPrompt { id mode status }
      contextAccepted code error
    }
  }
`;

export const STEER_SESSION_LEGACY = `
  mutation SteerSessionLegacy($sessionId: ID!, $content: String) {
    steerSession(sessionId: $sessionId, content: $content) {
      id sessionId content mode status
    }
  }
`;

export const DISPATCH_QUEUED_PROMPT_LEGACY = `
  mutation DispatchQueuedPromptLegacy($sessionId: ID!) {
    dispatchQueuedPrompt(sessionId: $sessionId) {
      id sessionId content mode status
    }
  }
`;

export const SESSION_PULL_REQUEST_LEGACY = `
  query SessionPullRequestLegacy($sessionId: ID!) {
    sessionPullRequest(sessionId: $sessionId) {
      number url title state draft baseBranch headBranch source
    }
  }
`;

export const CREATE_SESSION_PULL_REQUEST_LEGACY = `
  mutation CreateSessionPullRequestLegacy($sessionId: ID!, $title: String!, $body: String, $baseBranch: String, $draft: Boolean) {
    createSessionPullRequest(sessionId: $sessionId, title: $title, body: $body, baseBranch: $baseBranch, draft: $draft) {
      success created
      pullRequest { number url title state draft baseBranch headBranch source }
      code error
    }
  }
`;

export const ENQUEUE_SESSION_PROMPT = `
  mutation EnqueueSessionPrompt($sessionId: ID!, $content: String!, $mode: QueuedPromptMode) {
    enqueueSessionPrompt(sessionId: $sessionId, content: $content, mode: $mode) {
      id sessionId content mode status
    }
  }
`;

export const RECENT_GITHUB_QUERIES = `
  query RecentGithubQueries {
    githubAccounts { id githubLogin }
    githubAppUrl { url state }
    commitSettings { committerType customName customEmail commitWithBot }
    personalGithubAccounts { id githubLogin }
  }
`;

// ---------------------------------------------------------------------------
// Mock GitHub + fixtures
// ---------------------------------------------------------------------------

export async function startTrackerMockGitHub(): Promise<MockGitHubServer | null> {
  const base = process.env.GITHUB_API_BASE;
  if (!base) return null;
  const port = Number(new URL(base).port || 80);
  try {
    return await startMockGitHubServer({ port });
  } catch {
    return null;
  }
}

export async function seedGithubAccountFixture(input: {
  user: FrontUser;
  workspaceId?: string;
  tenantId?: string;
  githubUserId?: number;
  githubLogin?: string;
  installations: Array<{
    installationId: number;
    accountLogin: string;
    accountType: 'User' | 'Organization';
    repos: Array<{ fullName: string; read?: boolean; write?: boolean }>;
  }>;
}): Promise<{
  accountId: string;
  accountObjectId: mongoose.Types.ObjectId;
  workspaceId: string;
  installationObjectIds: mongoose.Types.ObjectId[];
  installationIds: number[];
}> {
  const db = await getDb();
  const workspaceId =
    input.workspaceId ?? String(await personalGlobalWorkspaceId(db, input.user.userId));
  const now = new Date();
  const accountObjectId = oid();
  const githubUserId = input.githubUserId ?? 800000 + Math.floor(Math.random() * 100000);
  const githubLogin = input.githubLogin ?? `octo-${githubUserId}`;
  await db.collection('githubaccounts').insertOne({
    _id: accountObjectId,
    userId: input.user.userId,
    tenantId: input.tenantId ?? input.user.tenantId,
    workspaceId,
    githubUserId,
    githubLogin,
    githubAvatarUrl: null,
    accessToken: `gho_tracker_test_${githubUserId}`,
    tokenExpiresAt: null,
    createdAt: now,
    updatedAt: now,
  });
  const installationObjectIds: mongoose.Types.ObjectId[] = [];
  const installationIds: number[] = [];
  for (const installation of input.installations) {
    const id = oid();
    installationObjectIds.push(id);
    installationIds.push(installation.installationId);
    await db.collection('githubinstallations').insertOne({
      _id: id,
      accountId: accountObjectId,
      githubUserId,
      installationId: installation.installationId,
      accountLogin: installation.accountLogin,
      accountType: installation.accountType,
      repos: installation.repos.map((repo, index) => ({
        repoId: 900000 + index,
        repoName: repo.fullName.split('/')[1],
        fullName: repo.fullName,
        private: false,
        permissions: { read: repo.read !== false, write: repo.write === true },
      })),
      createdAt: now,
      updatedAt: now,
    });
  }
  return {
    accountId: accountObjectId.toString(),
    accountObjectId,
    workspaceId,
    installationObjectIds,
    installationIds,
  };
}

export async function updateInstallationFixture(
  installationObjectId: mongoose.Types.ObjectId,
  patch: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  await db.collection('githubinstallations').updateOne(
    { _id: installationObjectId },
    { $set: patch },
  );
}

export async function seedBindingForWorkspace(input: {
  user: FrontUser;
  controllerId: string;
  workspacePath: string;
  repoFullName: string;
  accountId: string;
  targetPath?: string;
}): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  // clonePath = posix.join(targetPath, repoFullName)；为让 binding 命中 workspacePath，
  // 当 workspacePath 以 `/<owner>/<repo>` 结尾时 targetPath 取其前缀。
  const suffix = `/${input.repoFullName.trim()}`;
  const targetPath =
    input.targetPath ??
    (input.workspacePath.endsWith(suffix)
      ? input.workspacePath.slice(0, -suffix.length) || '/'
      : path.posix.dirname(input.workspacePath));
  await db.collection('cloud_host_github_bindings').insertOne({
    _id: id,
    userId: input.user.userId,
    tenantId: input.user.tenantId,
    controllerId: oid(input.controllerId),
    accountId: oid(input.accountId),
    repoFullName: input.repoFullName,
    targetPath,
    createdAt: now,
    updatedAt: now,
  });
  return id.toString();
}

// ---------------------------------------------------------------------------
// Fake controller harness
// ---------------------------------------------------------------------------

export type TrackerCommandResult = Record<string, any> | null;
export type TrackerResponder = (
  command: Record<string, any>,
) => TrackerCommandResult | Promise<TrackerCommandResult>;

export interface TrackerHarness {
  fake: FakeController;
  controllerId: string;
  workspaceIds: string[];
  workspaceId: string;
  workspacePath: string;
  trackerCommands: Record<string, any>[];
  acpMessages: Array<Record<string, any>>;
  acpCancels: Array<Record<string, any>>;
  setResponder(responder: TrackerResponder | null): void;
  setSilent(silent: boolean): void;
  setDelay(ms: number): void;
  setDefaultOrigin(originUrl: string): void;
  setPathOrigin(path: string, originUrl: string): void;
  setGitPrViewResult(result: Record<string, any>): void;
  emitAcpStartAck(sessionId: string, delayMs?: number): Promise<void>;
  dispose(): void;
}

export async function setupTrackerHarness(
  user: FrontUser,
  options: {
    tag: string;
    workspacePaths?: string[];
    fakeOpts?: FakeControllerOptions;
    defaultOrigin?: string;
    createWorkspaces?: boolean;
  },
): Promise<TrackerHarness> {
  const fake = await registerFakeController(user.token, options.tag, {
    type: 'local',
    isGitRepo: true,
    ...(options.fakeOpts ?? {}),
  });
  const pathOrigins = new Map<string, string>();
  let defaultOrigin = options.defaultOrigin ?? 'git@github.com:owner/repo.git';
  let gitPrViewResult: Record<string, any> = {
    success: false,
    existed: false,
    code: 'GH_UNAVAILABLE',
  };
  let silent = false;
  let delayMs = 0;
  const trackerCommands: Record<string, any>[] = [];
  const acpMessages: Array<Record<string, any>> = [];
  const acpCancels: Array<Record<string, any>> = [];
  let responder: TrackerResponder | null = null;

  const harness: TrackerHarness = {
    fake,
    controllerId: fake.controllerId,
    workspaceIds: [],
    workspaceId: '',
    workspacePath: (options.workspacePaths ?? ['/home/fake/project'])[0],
    trackerCommands,
    acpMessages,
    acpCancels,
    setResponder(next) {
      responder = next;
    },
    setSilent(next) {
      silent = next;
    },
    setDelay(ms) {
      delayMs = Math.max(0, ms);
    },
    setDefaultOrigin(originUrl) {
      defaultOrigin = originUrl;
    },
    setPathOrigin(workspacePath, originUrl) {
      pathOrigins.set(workspacePath, originUrl);
    },
    setGitPrViewResult(result) {
      gitPrViewResult = result;
    },
    async emitAcpStartAck(sessionId, nextDelayMs = 0) {
      const start = await waitFor(
        () => [...fake.starts].reverse().find((entry) => entry.sessionId === sessionId),
        15_000,
        `acp:start for session ${sessionId}`,
      );
      if (nextDelayMs > 0) await sleep(nextDelayMs);
      fake.client.emit('acp:start:result', {
        requestId: start.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_${options.tag}_${sessionId}`,
        modes: [],
        configOptions: [],
        capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.30.0' } },
      });
    },
    dispose() {
      fake.disconnect();
    },
  };

  fake.client.on('git:status', (data: { requestId: string; path?: string }) => {
    const originUrl = (data.path && pathOrigins.get(data.path)) ?? defaultOrigin;
    fake.client.emit('git:status:result', {
      requestId: data.requestId,
      success: true,
      isClean: true,
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 0,
      behind: 0,
      originUrl,
      staged: [],
      unstaged: [],
      untracked: [],
    });
  });

  fake.client.on('git:pr', (data: { requestId: string }) => {
    fake.client.emit('git:pr:result', {
      requestId: data.requestId,
      ...gitPrViewResult,
    });
  });

  fake.client.on('github:tracker', (command: Record<string, any>) => {
    trackerCommands.push(command);
    if (silent) return;
    const run = async () => {
      const result = responder
        ? await responder(command)
        : defaultTrackerResult(String(command.action));
      if (result === null || result === undefined) return;
      if (delayMs > 0) await sleep(delayMs);
      fake.client.emit('github:tracker:result', {
        requestId: command.requestId,
        ...result,
      });
    };
    void run().catch(() => undefined);
  });

  fake.client.on('acp:message', (data: Record<string, any>) => {
    acpMessages.push(data);
  });
  fake.client.on('acp:cancel', (data: Record<string, any>) => {
    acpCancels.push(data);
  });

  if (options.createWorkspaces !== false) {
    const paths = options.workspacePaths ?? ['/home/fake/project'];
    for (const workspacePath of paths) {
      const workspaceId = await createWorkspace(user.token, fake.controllerId, {
        path: workspacePath,
        git: true,
      });
      harness.workspaceIds.push(workspaceId);
    }
    harness.workspaceId = harness.workspaceIds[0];
  }
  return harness;
}

export interface LabelTrackingResponderOptions {
  /** label_list 成功结果（完整 `{success,data}` 形态）；null 表示静默不回执 */
  result?: Record<string, any> | null;
  code?: string;
  error?: string;
  retryAfterSeconds?: number;
  delayMs?: number;
  silent?: boolean;
  /** 仅拦截该 action，其他 action 走默认 fixture；缺省 label_list */
  action?: string;
  /** 可选完整自定义 responder（覆盖 result/code 配置） */
  responder?: TrackerResponder | null;
}

/** 薄封装：为 github:tracker `label_list` 配置回执（复用 harness.setResponder/setDelay/setSilent）。 */
export function setLabelTrackingResponder(
  harness: TrackerHarness,
  options: LabelTrackingResponderOptions,
): void {
  const action = options.action ?? 'label_list';
  if (options.delayMs !== undefined) harness.setDelay(options.delayMs);
  if (options.silent !== undefined) harness.setSilent(options.silent);
  if (options.responder !== undefined) {
    harness.setResponder(options.responder);
    return;
  }
  if (options.result !== undefined && options.code === undefined) {
    const result = options.result;
    harness.setResponder((command) => {
      if (String(command.action) !== action) return defaultTrackerResult(String(command.action));
      return result === null ? null : clone(result);
    });
    return;
  }
  if (options.code !== undefined) {
    harness.setResponder((command) => {
      if (String(command.action) !== action) return defaultTrackerResult(String(command.action));
      return {
        success: false,
        code: options.code,
        ...(options.error !== undefined
          ? { error: options.error }
          : { error: 'github tracker error' }),
        ...(options.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: options.retryAfterSeconds }
          : {}),
      };
    });
    return;
  }
  harness.setResponder(null);
}

export async function readTrackerRedisKeys(pattern = 'github:tracker:*'): Promise<string[]> {
  if (!HAS_REDIS) return [];
  return getRedis().keys(pattern);
}

export async function cleanupLabelFixtures(resources: TrackerCleanupResources): Promise<void> {
  await cleanupTrackerResources(resources);
}

export async function createTrackerSession(
  user: FrontUser,
  harness: TrackerHarness,
  workspaceId: string,
  opts: { enableWorktree?: boolean; waitIdle?: boolean; headers?: Record<string, string>; acpServerType?: string } = {},
): Promise<{ id: string; status: string; controllerId: string; cwd: string }> {
  const data = await gql<{
    createSession: {
      session: { id: string; status: string; controllerId: string; cwd: string };
    };
  }>(
    `
      mutation CreateTrackerSession($input: CreateSessionInput!) {
        createSession(input: $input) {
          session { id status controllerId cwd }
        }
      }
    `,
    {
      input: {
        controllerId: harness.controllerId,
        workingDirectoryId: workspaceId,
        acpServerType: opts.acpServerType ?? 'opencode',
        enableWorktree: opts.enableWorktree === true,
      },
    },
    user.token,
    opts.headers,
  );
  const session = data.createSession.session;
  if (opts.waitIdle !== false) {
    await waitSessionIdling(user.token, session.id, 15_000);
  }
  return session;
}

export function sessionMessageContents(harness: TrackerHarness, sessionId: string): string[] {
  const contents: string[] = [];
  for (const payload of harness.acpMessages) {
    if (payload.sessionId !== sessionId) continue;
    const message = (payload.message ?? {}) as Record<string, any>;
    if (typeof message.content === 'string') contents.push(message.content);
    else if (typeof message.content?.content === 'string') contents.push(message.content.content);
    else if (typeof message.content?.text === 'string') contents.push(message.content.text);
  }
  for (const entry of harness.fake.timeline) {
    if (entry.event !== 'acp:message') continue;
    const payload = (entry.payload ?? {}) as Record<string, any>;
    if (payload.sessionId !== sessionId) continue;
    const message = (payload.message ?? {}) as Record<string, any>;
    if (typeof message.content === 'string') contents.push(message.content);
  }
  return Array.from(new Set(contents));
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

export interface TrackerCleanupResources {
  harnesses?: TrackerHarness[];
  controllerIds?: string[];
  workspaceIds?: string[];
  sessionIds?: string[];
  accounts?: Array<{ accountId: string; installationObjectIds: string[]; installationIds: number[] }>;
  bindingIds?: string[];
  redisSubstrings?: string[];
}

export async function cleanupTrackerResources(resources: TrackerCleanupResources): Promise<void> {
  for (const harness of resources.harnesses ?? []) {
    try {
      harness.dispose();
    } catch {
      // ignore
    }
  }
  if (HAS_MONGO) {
    try {
      const db = await getDb();
      const controllerIds = (resources.controllerIds ?? []).filter(Boolean).map((id) => oid(id));
      const controllerDocs = controllerIds.length
        ? await db.collection('controllers').find({ _id: { $in: controllerIds } }).toArray()
        : [];
      const keyIds = controllerDocs.map((doc) => doc.keyId).filter(Boolean);
      if (keyIds.length) await db.collection('controllerkeys').deleteMany({ _id: { $in: keyIds } });
      if (controllerIds.length) await db.collection('controllers').deleteMany({ _id: { $in: controllerIds } });
      if (resources.workspaceIds?.length) {
        const workspaceObjectIds = resources.workspaceIds.map((id) => oid(id));
        await db.collection('workingdirectories').deleteMany({ _id: { $in: workspaceObjectIds } });
        await db.collection('controllerworkspaces').deleteMany({ _id: { $in: workspaceObjectIds } });
      }
      if (resources.sessionIds?.length) {
        const sessionObjectIds = resources.sessionIds.map((id) => oid(id));
        await db.collection('sessions').deleteMany({ _id: { $in: sessionObjectIds } });
        await db.collection('sessionqueuedprompts').deleteMany({ sessionId: { $in: sessionObjectIds } });
        await db.collection('acpmessages').deleteMany({ sessionId: { $in: sessionObjectIds } });
      }
      if (resources.bindingIds?.length) {
        await db
          .collection('cloud_host_github_bindings')
          .deleteMany({ _id: { $in: resources.bindingIds.map((id) => oid(id)) } });
      }
      for (const account of resources.accounts ?? []) {
        await db.collection('githubaccounts').deleteOne({ _id: oid(account.accountId) });
        if (account.installationObjectIds.length) {
          await db
            .collection('githubinstallations')
            .deleteMany({ _id: { $in: account.installationObjectIds.map((id) => oid(id)) } });
        }
        if (account.installationIds.length) {
          await db
            .collection('githubinstallations')
            .deleteMany({ installationId: { $in: account.installationIds } });
        }
      }
    } catch {
      // cleanup best effort
    }
  }
  if (HAS_REDIS && resources.redisSubstrings?.length) {
    try {
      const redis = getRedis();
      const keys = await redis.keys('github:tracker:*');
      for (const key of keys) {
        if (resources.redisSubstrings.some((part) => key.includes(part))) {
          await redis.del(key).catch(() => undefined);
        }
      }
    } catch {
      // ignore
    }
  }
}

export { createFrontUser };
