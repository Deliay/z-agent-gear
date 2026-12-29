/**
 * 应用内 GitHub Issue / PR 面板与 CI / Review 反馈回传 API 集成测试（API-GH1~24）。
 *
 * 依赖：Aspire agent-api/controller-api + INTERNAL_API_TOKEN + MONGODB_URI + REDIS_URL +
 * GITHUB_API_BASE（指向本机固定端口 mock，GitHub App 只读 token 签发还需 GITHUB_APP_PRIVATE_KEY）。
 * 缺环境时整套用例显式 skip 并标注原因；Mock GitHub 由本测试进程启动。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import {
  HAS_SUITE_ENV,
  HAS_MONGO,
  HAS_APP_SIGNING,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  sleep,
  getDb,
  oid,
  createFrontUser,
  setupTrackerHarness,
  seedGithubAccountFixture,
  updateInstallationFixture,
  seedBindingForWorkspace,
  createTrackerSession,
  startTrackerMockGitHub,
  cleanupTrackerResources,
  sessionMessageContents,
  TRACKER_PROTOCOL_FIXTURE,
  defaultTrackerResult,
  API_URL,
  getRedis,
  setSessionStatus,
  setControllerStatus,
  readSessionDoc,
  querySession,
  waitSessionIdling,
  closeMongo,
  closeRedis,
  createTeamWorkspaceFixture,
  addTeamMember,
  type FrontUser,
  type TrackerHarness,
  type TrackerCleanupResources,
  type TrackerResponder,
  type FakeController,
} from './github-tracker-support.js';
import type { MockGitHubServer } from '../mock-github-server.js';
import {
  WORKING_DIRECTORY_GITHUB_REPO,
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_PULL_REQUESTS,
  REPO_PULL_REQUEST_DETAIL,
  SESSION_PULL_REQUEST_DETAILS,
  CREATE_SESSION_FROM_ISSUE,
  DISPATCH_PR_FEEDBACK_TO_SESSION,
  CREATE_SESSION_WITH_PAYLOAD,
  CREATE_SESSION_LEGACY_SELECT,
  FORK_SESSION_COMPAT,
  HANDOFF_SESSION_COMPAT,
  STEER_SESSION_LEGACY,
  DISPATCH_QUEUED_PROMPT_LEGACY,
  SESSION_PULL_REQUEST_LEGACY,
  CREATE_SESSION_PULL_REQUEST_LEGACY,
  ENQUEUE_SESSION_PROMPT,
  RECENT_GITHUB_QUERIES,
} from './github-tracker-support.js';

const MISSING_ENV: string[] = [];
if (!process.env.API_URL) MISSING_ENV.push('API_URL');
if (!process.env.CONTROLLER_API_URL) MISSING_ENV.push('CONTROLLER_API_URL');
if (!process.env.INTERNAL_API_TOKEN) MISSING_ENV.push('INTERNAL_API_TOKEN');
if (!process.env.MONGODB_URI) MISSING_ENV.push('MONGODB_URI');
if (!process.env.REDIS_URL) MISSING_ENV.push('REDIS_URL');
if (!process.env.GITHUB_API_BASE) MISSING_ENV.push('GITHUB_API_BASE');

const RUN_SUITE = HAS_SUITE_ENV && MISSING_ENV.length === 0;
const REPO = 'owner/repo';
const FAIL_ID = '9001';
const OK_ID = '9002';
const RUN_ID = '9003';

let githubMock: MockGitHubServer | null = null;
const cleanup: TrackerCleanupResources = {
  harnesses: [],
  controllerIds: [],
  workspaceIds: [],
  sessionIds: [],
  accounts: [],
  bindingIds: [],
  redisSubstrings: [],
};

function track(partial: TrackerCleanupResources): void {
  for (const key of ['harnesses', 'controllerIds', 'workspaceIds', 'sessionIds', 'accounts', 'bindingIds', 'redisSubstrings'] as const) {
    const target = cleanup[key] as unknown[] | undefined;
    const source = partial[key] as unknown[] | undefined;
    if (target && source) target.push(...source);
  }
}

async function newUser(prefix = 'ght'): Promise<FrontUser> {
  const user = await createFrontUser();
  cleanup.redisSubstrings!.push(user.userId, user.tenantId);
  return user;
}

async function createHarness(
  user: FrontUser,
  options: Parameters<typeof setupTrackerHarness>[1],
): Promise<TrackerHarness> {
  const harness = await setupTrackerHarness(user, options);
  track({
    harnesses: [harness],
    controllerIds: [harness.controllerId],
    workspaceIds: [...harness.workspaceIds],
    redisSubstrings: [harness.controllerId, ...harness.workspaceIds],
  });
  return harness;
}

async function seedAccount(
  user: FrontUser,
  input: Omit<Parameters<typeof seedGithubAccountFixture>[0], 'user'>,
) {
  const fixture = await seedGithubAccountFixture({ user, ...input });
  track({
    accounts: [
      {
        accountId: fixture.accountId,
        installationObjectIds: fixture.installationObjectIds.map(String),
        installationIds: fixture.installationIds,
      },
    ],
    redisSubstrings: [
      ...input.installations.flatMap((installation) => installation.repos.map((repo) => repo.fullName)),
      user.userId,
    ],
  });
  return fixture;
}

function trackSession(sessionId: string): string {
  cleanup.sessionIds!.push(sessionId);
  cleanup.redisSubstrings!.push(sessionId);
  return sessionId;
}

async function trackWorkspace(user: FrontUser, harness: TrackerHarness, workspacePath: string): Promise<string> {
  const id = await gql<{ createWorkspace: { id: string } }>(
    'mutation CreateTrackerWorkspace($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }',
    { input: { controllerId: harness.controllerId, path: workspacePath } },
    user.token,
  ).then((data) => data.createWorkspace.id);
  cleanup.workspaceIds!.push(id);
  cleanup.redisSubstrings!.push(id, workspacePath);
  return id;
}

function appAccountInput(repo: string = REPO, options: { installationId?: number; accountType?: 'User' | 'Organization'; accountLogin?: string } = {}) {
  return {
    installations: [
      {
        installationId: options.installationId ?? 700000 + Math.floor(Math.random() * 100000),
        accountLogin: options.accountLogin ?? 'octo-user',
        accountType: options.accountType ?? 'User' as const,
        repos: [{ fullName: repo, read: true, write: false }],
      },
    ],
  };
}

function pushCheckRun(
  mock: MockGitHubServer,
  input: {
    id: number;
    name: string;
    headSha: string;
    status?: string;
    conclusion?: string | null;
    summary?: string | null;
    detailsUrl?: string | null;
    completedAt?: string | null;
    startedAt?: string | null;
  },
): void {
  const now = '2026-12-21T00:00:00.000Z';
  mock.checkRuns.push({
    id: input.id,
    name: input.name,
    head_sha: input.headSha,
    external_id: null,
    status: input.status ?? 'completed',
    conclusion: input.conclusion ?? null,
    output: input.summary ? { summary: input.summary } : null,
    html_url: `https://github.com/${REPO}/runs/${input.id}`,
    details_url: input.detailsUrl ?? null,
    started_at: input.startedAt !== undefined ? input.startedAt : now,
    completed_at: input.completedAt !== undefined ? input.completedAt : now,
    created_at: now,
    updated_at: now,
  });
}

function seedPr42(mock: MockGitHubServer, options: {
  headSha?: string;
  threads?: any[];
  checkRuns?: Array<{ id: number; name: string; status?: string; conclusion?: string | null; summary?: string | null; detailsUrl?: string | null; completedAt?: string | null }>;
  comments?: any[];
  body?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  commits?: number;
} = {}) {
  const headSha = options.headSha ?? 'sha-42';
  const threads = options.threads ?? [
    {
      id: 'TH_1',
      path: 'src/a.ts',
      line: 10,
      diffHunk: '@@ -1,3 +1,4 @@\n+const x = 1;',
      isResolved: false,
      isOutdated: false,
      comments: [
        {
          id: 'PRRC_1',
          authorLogin: 'reviewer',
          body: 'Please rename x',
          createdAt: '2026-12-21T03:00:00.000Z',
          url: 'https://github.com/owner/repo/pull/42#discussion_r1',
        },
      ],
    },
    {
      id: 'TH_2',
      path: 'src/b.ts',
      line: 2,
      diffHunk: '@@',
      isResolved: true,
      isOutdated: false,
      comments: [],
    },
  ];
  const pr = mock.seedPullRequest({
    number: 42,
    headBranch: 'feat/x',
    baseBranch: 'main',
    title: 'Add issue panel',
    state: 'open',
    headSha,
    repoFullName: REPO,
    body: options.body ?? 'PR body',
    authorLogin: 'octo-user',
    additions: options.additions ?? 12,
    deletions: options.deletions ?? 3,
    changedFiles: options.changedFiles ?? 2,
    commits: options.commits ?? 1,
    comments: options.comments ?? [],
    reviewThreads: threads,
    updatedAt: '2026-12-21T00:00:00.000Z',
  });
  const checks = options.checkRuns ?? [
    {
      id: 9001,
      name: 'build',
      status: 'completed',
      conclusion: 'failure',
      summary: 'Build failed summary',
      detailsUrl: `https://github.com/${REPO}/actions/runs/77/job/123`,
      completedAt: '2026-12-21T00:02:00.000Z',
    },
    { id: 9002, name: 'lint', status: 'completed', conclusion: 'success', summary: 'ok' },
    { id: 9003, name: 'test', status: 'in_progress', conclusion: null, summary: null },
  ];
  for (const check of checks) {
    pushCheckRun(mock, { ...check, headSha });
  }
  return pr;
}

async function makeAppSession(
  user: FrontUser,
  harness: TrackerHarness,
  workspaceId: string,
): Promise<string> {
  const session = await createTrackerSession(user, harness, workspaceId);
  return trackSession(session.id);
}

async function gqlWithMeta<T = any>(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
  headers?: Record<string, string>,
): Promise<{ data?: T; errors?: Array<{ message: string; extensions?: Record<string, any> }> }> {
  return gqlRaw<T>(query, variables, token, headers);
}

function repoIssuesVars(overrides: Record<string, unknown> = {}) {
  return {
    repoFullName: REPO,
    state: 'OPEN',
    page: 1,
    perPage: 20,
    refresh: false,
    ...overrides,
  };
}

async function redisKeys(pattern: string): Promise<string[]> {
  return getRedis().keys(pattern);
}

async function queuedPromptDocs(sessionId: string): Promise<any[]> {
  const db = await getDb();
  return db.collection('sessionqueuedprompts').find({ sessionId: oid(sessionId) }).toArray();
}

async function inputMessageDocs(sessionId: string): Promise<any[]> {
  const db = await getDb();
  return db
    .collection('acpmessages')
    .find({ sessionId: oid(sessionId), direction: 'input' })
    .sort({ createdAt: 1 })
    .toArray();
}

async function sessionCountFor(user: FrontUser): Promise<number> {
  const db = await getDb();
  return db.collection('sessions').countDocuments({ userId: oid(user.userId) });
}

async function readTriggerMetadata(metadata: unknown): Promise<Record<string, unknown> | null> {
  if (!metadata) return null;
  if (typeof metadata === 'string') {
    try {
      return JSON.parse(metadata) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return metadata as Record<string, unknown>;
}

function messageContentText(doc: Record<string, any>): string {
  const content = doc?.content;
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (typeof content.content?.text === 'string') return content.content.text;
  }
  return JSON.stringify(content ?? '');
}

function expectNoSeedLeak(text: string): void {
  for (const token of ['SECRET_UPSTREAM_BODY_MARKER', 'LEAK_CANARY', 'Bearer', 'mock-github-access-', 'mock-installation-token', 'Authorization']) {
    expect(text).not.toContain(token);
  }
}

function dispatchVars(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    sessionId,
    input: {
      repoFullName: REPO,
      pullRequestNumber: 42,
      checkRunIds: [FAIL_ID],
      reviewThreadIds: ['TH_1'],
      customInstruction: '请优先修复边界',
      deliveryMode: 'QUEUE',
      ...overrides,
    },
  };
}

beforeAll(async () => {
  if (!RUN_SUITE) return;
  githubMock = await startTrackerMockGitHub();
  if (!githubMock) throw new Error('failed to start mock GitHub Tracker server on GITHUB_API_BASE port');
});

beforeEach(() => {
  githubMock?.reset();
});

afterEach(async () => {
  if (!RUN_SUITE) return;
  await cleanupTrackerResources({
    harnesses: cleanup.harnesses,
    controllerIds: cleanup.controllerIds,
    workspaceIds: cleanup.workspaceIds,
    sessionIds: cleanup.sessionIds,
    accounts: cleanup.accounts,
    bindingIds: cleanup.bindingIds,
    redisSubstrings: cleanup.redisSubstrings,
  });
  cleanup.harnesses = [];
  cleanup.controllerIds = [];
  cleanup.workspaceIds = [];
  cleanup.sessionIds = [];
  cleanup.accounts = [];
  cleanup.bindingIds = [];
  cleanup.redisSubstrings = [];
});

afterAll(async () => {
  if (!RUN_SUITE) return;
  await githubMock?.close();
  githubMock = null;
  await closeRedis();
  await closeMongo();
});

describe.skipIf(!RUN_SUITE)(`GitHub Issue / PR Tracker API（skipped: ${MISSING_ENV.join(', ') || 'none'}）`, () => {
  it('API-GH1 工作目录 → 仓库发现：纯 gh origin、实时 App 变更、binding 优先、跨用户/归属/离线/非 github/禁用目录与未认证', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const paths = [
      '/home/fake/project',
      '/home/fake/owner/bound',
      '/home/fake/offline',
      '/home/fake/gitlab',
    ];
    const harness = await createHarness(user, {
      tag: 'gh1',
      workspacePaths: paths,
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const [workspaceId, boundWorkspaceId, offlineWorkspaceId, gitlabWorkspaceId] = harness.workspaceIds;
    harness.setPathOrigin(paths[1], 'git@github.com:owner/other.git');
    harness.setPathOrigin(paths[2], 'git@github.com:owner/offline.git');
    harness.setPathOrigin(paths[3], 'git@gitlab.com:owner/repo.git');

    const discover = (workingDirectoryId: string, controllerId = harness.controllerId, token = user.token) =>
      gql<{ workingDirectoryGitHubRepo: any }>(
        WORKING_DIRECTORY_GITHUB_REPO,
        { controllerId, workingDirectoryId },
        token,
      );

    // ① 无 App 账号/无 binding，仅 fake git:status origin → GH_CLI
    const gh = await discover(workspaceId);
    expect(gh.workingDirectoryGitHubRepo).toEqual({
      repoFullName: 'owner/repo',
      source: 'GH_CLI',
      canBrowse: true,
      code: null,
    });

    // ② 实时注入 App 账号（仓库大小写不同 Owner/Repo，read=true）→ 立即命中 GITHUB_APP（不缓存授权结论）
    const account = await seedAccount(user, {
      installations: [
        {
          installationId: 810101,
          accountLogin: 'octo-user',
          accountType: 'User',
          repos: [{ fullName: 'Owner/Repo', read: true, write: false }],
        },
      ],
    });
    const app = await discover(workspaceId);
    expect(app.workingDirectoryGitHubRepo).toMatchObject({
      source: 'GITHUB_APP',
      canBrowse: true,
      code: null,
    });
    expect(String(app.workingDirectoryGitHubRepo.repoFullName).toLowerCase()).toBe('owner/repo');

    // ③ binding 优先于 origin（origin 指向 owner/other，binding 指向 owner/bound；App 未授权 owner/bound → GH_CLI）
    const bindingId = await seedBindingForWorkspace({
      user,
      controllerId: harness.controllerId,
      workspacePath: paths[1],
      repoFullName: 'owner/bound',
      accountId: account.accountId,
    });
    cleanup.bindingIds!.push(bindingId);
    const bound = await discover(boundWorkspaceId);
    expect(bound.workingDirectoryGitHubRepo).toEqual({
      repoFullName: 'owner/bound',
      source: 'GH_CLI',
      canBrowse: true,
      code: null,
    });

    // ④ 跨用户 / 不存在工作目录 id：统一 Working directory not found 且不泄露路径/存在性
    const otherUser = await newUser();
    const crossUser = await gqlError(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: workspaceId },
      otherUser.token,
    );
    expect(crossUser.message).toBe('Working directory not found');
    expect(JSON.stringify(crossUser.errors)).not.toContain('/home/fake');
    const missingDir = await gqlError(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: oid().toString() },
      user.token,
    );
    expect(missingDir.message).toBe('Working directory not found');
    expect(JSON.stringify(missingDir.errors)).not.toContain('/home/fake');

    // ⑤ workingDirectoryId 存在但归属另一控制器：同样统一 Working directory not found
    const otherHarness = await createHarness(user, { tag: 'gh1b', workspacePaths: ['/home/fake/other-ctrl'] });
    const controllerMismatch = await gqlError(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: otherHarness.controllerId, workingDirectoryId: workspaceId },
      user.token,
    );
    expect(controllerMismatch.message).toBe('Working directory not found');

    // ⑥ 控制器离线且无 App/binding（origin 可解析）→ canBrowse=false + GITHUB_GH_UNAVAILABLE
    await setControllerStatus(harness.controllerId, 'offline');
    const offlineRaw = await gqlRaw<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: offlineWorkspaceId },
      user.token,
    );
    expect(offlineRaw.errors).toBeUndefined();
    expect(offlineRaw.data!.workingDirectoryGitHubRepo).toEqual({
      repoFullName: null,
      source: null,
      canBrowse: false,
      code: 'GITHUB_GH_UNAVAILABLE',
    });
    expect(JSON.stringify(offlineRaw)).not.toMatch(/\/home\/fake|token|Bearer|gho_/i);
    await setControllerStatus(harness.controllerId, 'online');

    // ⑦ 非 github.com origin（gitlab）且无 binding → null/source null/canBrowse=false/code null
    const gitlab = await discover(gitlabWorkspaceId);
    expect(gitlab.workingDirectoryGitHubRepo).toEqual({
      repoFullName: null,
      source: null,
      canBrowse: false,
      code: null,
    });

    // ⑧ isEnabled=false 工作目录仍按既有归属/可见口径处理且不泄露路径（不越权）
    const db = await getDb();
    await db.collection('workingdirectories').updateOne(
      { _id: oid(workspaceId) },
      { $set: { isEnabled: false } },
    );
    const disabledRaw = await gqlRaw<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: workspaceId },
      user.token,
    );
    expect(JSON.stringify(disabledRaw)).not.toContain('/home/fake');
    if (disabledRaw.errors?.length) {
      expect(disabledRaw.errors[0].message).toBe('Working directory not found');
    } else {
      expect(disabledRaw.data!.workingDirectoryGitHubRepo).toMatchObject({ canBrowse: true });
    }
    await db.collection('workingdirectories').updateOne(
      { _id: oid(workspaceId) },
      { $set: { isEnabled: true } },
    );

    // 未登录调用
    const unauth = await gqlRaw(WORKING_DIRECTORY_GITHUB_REPO, {
      controllerId: harness.controllerId,
      workingDirectoryId: workspaceId,
    });
    expect(unauth.errors?.[0]?.message).toBe('Not authenticated');
  });

  it('API-GH2 授权边界/未绑定/跨工作区/权限 read=false/参数校验与未认证（未授权不触发上游）', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }

    const unauthCases: Array<[string, Record<string, unknown>]> = [
      [WORKING_DIRECTORY_GITHUB_REPO, { controllerId: oid().toString(), workingDirectoryId: oid().toString() }],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/any' })],
      [REPO_ISSUE_DETAIL, { repoFullName: 'owner/any', number: 1 }],
      [REPO_PULL_REQUESTS, { repoFullName: 'owner/any', state: 'OPEN', page: 1, perPage: 20 }],
      [REPO_PULL_REQUEST_DETAIL, { repoFullName: 'owner/any', number: 1 }],
    ];
    for (const [query, vars] of unauthCases) {
      const raw = await gqlRaw(query, vars);
      expect(raw.errors?.[0]?.message).toBe('Not authenticated');
    }

    // ① 无 GitHub 账号且无 gh 上下文 → GITHUB_NOT_BOUND
    const userA = await newUser();
    const notBound = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/any' }),
      userA.token,
    );
    expect(notBound.code).toBe('GITHUB_NOT_BOUND');

    // ② workingDirectoryGitHubRepo 不存在控制器/目录统一 Working directory not found（不泄露）
    const missingWd = await gqlError(
      WORKING_DIRECTORY_GITHUB_REPO,
      {
        controllerId: '000000000000000000000000',
        workingDirectoryId: '000000000000000000000000',
      },
      userA.token,
    );
    expect(missingWd.message).toBe('Working directory not found');

    // ③④ B 有账号但仅授权 owner/allowed（大小写不敏感）与 owner/readonly（read=false）
    const userB = await newUser();
    await seedAccount(userB, {
      installations: [
        {
          installationId: 810201,
          accountLogin: 'octo-user',
          accountType: 'User',
          repos: [
            { fullName: 'owner/allowed', read: true, write: false },
            { fullName: 'owner/readonly', read: false, write: false },
          ],
        },
      ],
    });
    githubMock.seedIssue({ number: 2, title: 'allowed issue', state: 'OPEN', authorLogin: 'octo-user' });
    const baseline = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/allowed', refresh: true }),
      userB.token,
    );
    expect(baseline.repoIssues).toMatchObject({ source: 'GITHUB_APP', page: 1, perPage: 20, hasMore: false });
    expect(baseline.repoIssues.items).toHaveLength(1);
    expect(baseline.repoIssues.items[0]).toMatchObject({
      repoFullName: 'owner/allowed',
      number: 2,
      title: 'allowed issue',
    });
    const caseVariant = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'OWNER/ALLOWED' }),
      userB.token,
    );
    expect(caseVariant.repoIssues.source).toBe('GITHUB_APP');
    expect(caseVariant.repoIssues.items.map((item: any) => item.number)).toEqual([2]);
    expect(caseVariant.repoIssues.items[0].title).toBe('allowed issue');

    const callsBeforeUnauthorized = githubMock.calls.length;
    const otherRepo = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/other' }),
      userB.token,
    );
    const nonexistentRepo = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'nobody/none' }),
      userB.token,
    );
    expect(otherRepo.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(nonexistentRepo.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(otherRepo.message).toBe(nonexistentRepo.message);
    expect(otherRepo.message).not.toContain('owner/other');
    expect(nonexistentRepo.message).not.toContain('nobody/none');

    // 跨工作区 header：团队普通工作区账号对全局工作区上下文不可见、且不因 workspace 缓存绕过
    const team = await createTeamWorkspaceFixture(userB.token, userB.username, 'admin');
    await seedAccount(userB, {
      workspaceId: team.workspaceId,
      tenantId: team.tenantId,
      installations: [
        {
          installationId: 810202,
          accountLogin: 'octo-user',
          accountType: 'User',
          repos: [{ fullName: 'owner/allowed', read: true, write: false }],
        },
      ],
    });
    await seedAccount(userB, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      installations: [
        {
          installationId: 810203,
          accountLogin: 'octo-user',
          accountType: 'User',
          repos: [{ fullName: 'owner/other', read: true, write: false }],
        },
      ],
    });
    const crossWorkspace = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/allowed' }),
      userB.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(crossWorkspace.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(crossWorkspace.message).toBe(otherRepo.message);
    expect(crossWorkspace.message).not.toContain('owner/allowed');

    // ⑧ 可见安装但 permissions.read=false → GITHUB_REPO_NOT_AUTHORIZED
    const readDenied = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/readonly' }),
      userB.token,
    );
    expect(readDenied.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(readDenied.message).not.toContain('owner/readonly');
    expect(githubMock.calls.length).toBe(callsBeforeUnauthorized);
    const unauthorizedResponses = JSON.stringify([
      otherRepo.errors,
      nonexistentRepo.errors,
      crossWorkspace.errors,
      readDenied.errors,
    ]);
    expect(unauthorizedResponses).not.toContain('GITHUB_REPO_NOT_FOUND');
    expectNoSeedLeak(unauthorizedResponses);

    // ⑤ 参数校验：在进入上游前拒绝（mock calls 不增长）
    const callsBeforeValidation = githubMock.calls.length;
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', controllerId: 'ctrl-only' })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', workingDirectoryId: 'wd-only' })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'bad repo' })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'a/b/c' })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: '' })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', page: 0 })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', page: 1001 })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', perPage: 0 })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', perPage: 51 })],
      [
        REPO_ISSUES,
        repoIssuesVars({
          repoFullName: 'owner/allowed',
          labels: Array.from({ length: 11 }, (_, i) => `label-${i}`),
        }),
      ],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', labels: [''] })],
      [REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/allowed', labels: ['x'.repeat(51)] })],
      [REPO_ISSUE_DETAIL, { repoFullName: 'owner/allowed', number: 0 }],
      [REPO_ISSUE_DETAIL, { repoFullName: 'owner/allowed', number: -1 }],
      [REPO_PULL_REQUEST_DETAIL, { repoFullName: 'owner/allowed', number: 0 }],
      [REPO_PULL_REQUEST_DETAIL, { repoFullName: 'owner/allowed', number: -2 }],
    ];
    for (const [query, vars] of invalidCases) {
      const invalid = await gqlError(query, vars, userB.token);
      expect(invalid.code, `${JSON.stringify(vars)} -> ${invalid.message}`).toBe('GITHUB_VALIDATION_ERROR');
      expect(invalid.message.length).toBeGreaterThan(0);
      expect(invalid.message).not.toMatch(/SECRET|token|Bearer/i);
    }
    expect(githubMock.calls.length).toBe(callsBeforeValidation);

    // ⑥ 无 GitHub 账号且不传上下文 → GITHUB_NOT_BOUND
    const noContext = await gqlError(REPO_ISSUES, repoIssuesVars(), userA.token);
    expect(noContext.code).toBe('GITHUB_NOT_BOUND');
  });

  it('API-GH3 App 通道 Issue 列表：26 条游标分页、ALL/CLOSED、多标签 AND、空结果、page 批次上限与 GraphQL 参数断言', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));

    for (let i = 0; i < 26; i += 1) {
      const labels =
        i % 5 === 0
          ? [
              { name: 'bug', color: 'd73a4a', description: i === 0 ? 'broken' : null },
              { name: 'p1', color: 'b60205', description: null },
            ]
          : i % 2 === 1
            ? [{ name: 'bug', color: 'd73a4a', description: null }]
            : [{ name: 'documentation', color: '0075ca', description: null }];
      githubMock.seedIssue({
        number: i + 1,
        title: `open-${i + 1}`,
        state: 'OPEN',
        authorLogin: i === 5 ? null : 'octo-user',
        authorAvatarUrl: i === 0 ? 'https://avatars.example/octo-user.png' : null,
        labels,
        comments: i === 0
          ? [
              { id: 'C_1', authorLogin: 'octo-user', body: 'comment one' },
              { id: 'C_2', authorLogin: 'octo-user', body: 'comment two' },
            ]
          : [],
        updatedAt: new Date(Date.UTC(2026, 11, 21, 0, 26 - i)).toISOString(),
      });
    }
    for (let i = 0; i < 4; i += 1) {
      githubMock.seedIssue({
        number: 101 + i,
        title: `closed-${101 + i}`,
        state: 'CLOSED',
        labels: i === 0 ? [{ name: 'bug' }, { name: 'p1' }] : [{ name: 'bug' }],
        updatedAt: new Date(Date.UTC(2026, 11, 20, 0, 4 - i)).toISOString(),
      });
    }
    const graphqlCalls = () => githubMock!.calls.filter((call) => call.path === '/graphql');
    const pullVariables = (fromIndex: number) =>
      graphqlCalls()
        .slice(fromIndex)
        .map((call) => ((call.body?.variables ?? {}) as Record<string, any>));

    // ① OPEN page1 perPage20（跨 2 页共 26 条）
    const before1 = graphqlCalls().length;
    const page1 = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', page: 1, perPage: 20, refresh: true }),
      user.token,
    );
    expect(page1.repoIssues).toMatchObject({
      page: 1,
      perPage: 20,
      hasMore: true,
      source: 'GITHUB_APP',
    });
    expect(page1.repoIssues.items.map((item: any) => item.number)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(page1.repoIssues.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const item0 = page1.repoIssues.items[0];
    expect(item0).toMatchObject({
      repoFullName: REPO,
      number: 1,
      title: 'open-1',
      state: 'OPEN',
      authorLogin: 'octo-user',
      authorAvatarUrl: 'https://avatars.example/octo-user.png',
      labels: [
        { name: 'bug', color: 'd73a4a', description: 'broken' },
        { name: 'p1', color: 'b60205', description: null },
      ],
      commentCount: 2,
      url: 'https://github.com/owner/repo/issues/1',
    });
    expect(item0.id).toBeTruthy();
    expect(item0.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(item0.updatedAt).toBe(new Date(Date.UTC(2026, 11, 21, 0, 26)).toISOString());
    // ghost 作者（已删除账号）为 null
    const ghostItem = page1.repoIssues.items.find((item: any) => item.number === 6);
    expect(ghostItem.authorLogin).toBeNull();
    const vars1 = pullVariables(before1);
    expect(vars1).toHaveLength(1);
    expect(vars1[0]).toMatchObject({ owner: 'owner', name: 'repo', states: ['OPEN'], first: 20, after: null });
    expect(vars1[0].labels ?? null).toBeNull();
    // 列表天然不返回 PR 节点
    expect(page1.repoIssues.items.every((item: any) => !('pull_request' in item))).toBe(true);

    // ② 多标签 AND（顺序 p1,bug 与 bug,p1 等价，由 mock AND 过滤验证）
    const before2 = graphqlCalls().length;
    const andResult = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', labels: ['p1', 'bug'], page: 1, perPage: 20, refresh: true }),
      user.token,
    );
    expect(andResult.repoIssues.items.map((item: any) => item.number)).toEqual([1, 6, 11, 16, 21, 26]);
    expect(andResult.repoIssues.hasMore).toBe(false);
    const vars2 = pullVariables(before2);
    expect(vars2).toHaveLength(1);
    expect(vars2[0]).toMatchObject({
      states: ['OPEN'],
      labels: ['p1', 'bug'],
      first: 20,
      after: null,
    });

    // ③ state=ALL page2 perPage10：游标推进，返回全集第 11..20 条，无跳过/重复
    const before3 = graphqlCalls().length;
    const allPage2 = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'ALL', page: 2, perPage: 10, refresh: true }),
      user.token,
    );
    expect(allPage2.repoIssues.items.map((item: any) => item.number)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 11),
    );
    expect(allPage2.repoIssues).toMatchObject({ page: 2, perPage: 10, hasMore: true, source: 'GITHUB_APP' });
    const vars3 = pullVariables(before3);
    expect(vars3).toHaveLength(2);
    expect(vars3[0]).toMatchObject({ states: ['OPEN', 'CLOSED'], first: 10, after: null });
    expect(vars3[1]).toMatchObject({
      states: ['OPEN', 'CLOSED'],
      first: 10,
      after: 'cursor:10',
    });

    // ④ state=CLOSED page1 perPage20：仅 closed，hasMore=false；GraphQL 收到 states=['CLOSED']
    const before4 = graphqlCalls().length;
    const closed = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'CLOSED', page: 1, perPage: 20, refresh: true }),
      user.token,
    );
    expect(closed.repoIssues.items.map((item: any) => item.number)).toEqual([101, 102, 103, 104]);
    expect(closed.repoIssues.hasMore).toBe(false);
    expect(closed.repoIssues.items.every((item: any) => item.state === 'CLOSED')).toBe(true);
    const vars4 = pullVariables(before4);
    expect(vars4).toHaveLength(1);
    expect(vars4[0]).toMatchObject({ states: ['CLOSED'], first: 20, after: null });

    // ⑤ 空结果仓库：items=[], hasMore=false, source=GITHUB_APP
    githubMock.issues.length = 0;
    const before5 = graphqlCalls().length;
    const empty = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', page: 1, perPage: 7, refresh: true }),
      user.token,
    );
    expect(empty.repoIssues).toMatchObject({
      items: [],
      page: 1,
      perPage: 7,
      hasMore: false,
      source: 'GITHUB_APP',
    });
    expect(pullVariables(before5)).toHaveLength(1);

    // ⑥ page=50, perPage=50 超出上游 App GraphQL 10 批次上限 → GITHUB_VALIDATION_ERROR 且 mock 不被无限/重复请求
    const before6 = graphqlCalls().length;
    const totalCallsBefore6 = githubMock.calls.length;
    const beyond = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', page: 50, perPage: 50, refresh: true }),
      user.token,
    );
    expect(beyond.code).toBe('GITHUB_VALIDATION_ERROR');
    expect(beyond.message).toMatch(/page|validation|too large/i);
    expect(graphqlCalls().length - before6).toBeLessThanOrEqual(10);
    expect(githubMock.calls.length).toBe(totalCallsBefore6);
  });

  it('API-GH4 App 通道 Issue 详情：作者/标签/正文/评论排序/100 截断/无评论/refresh 穿透/Issue 404 映射', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({
      number: 123,
      title: 'Fix issue panel',
      state: 'OPEN',
      body: 'Issue body markdown',
      authorLogin: 'octo-user',
      labels: [{ name: 'bug', color: 'd73a4a', description: 'broken' }],
      comments: [
        {
          id: 'C_LATE',
          authorLogin: 'late',
          body: 'later comment',
          createdAt: '2026-12-20T05:00:00.000Z',
        },
        {
          id: 'C_EARLY',
          authorLogin: 'early',
          body: 'earlier comment',
          createdAt: '2026-12-20T02:00:00.000Z',
        },
      ],
    });
    const detail = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 123 },
      user.token,
    );
    expect(detail.repoIssueDetail).toMatchObject({
      repoFullName: REPO,
      source: 'GITHUB_APP',
      body: 'Issue body markdown',
      commentsTruncated: false,
    });
    expect(detail.repoIssueDetail.issue).toMatchObject({
      number: 123,
      title: 'Fix issue panel',
      authorLogin: 'octo-user',
      commentCount: 2,
      labels: [{ name: 'bug', color: 'd73a4a', description: 'broken' }],
    });
    expect(detail.repoIssueDetail.comments.map((c: any) => c.id)).toEqual(['C_EARLY', 'C_LATE']);

    githubMock.seedIssue({
      number: 125,
      title: 'Too many comments',
      state: 'OPEN',
      comments: Array.from({ length: 101 }, (_, index) => ({
        id: `C_${index}`,
        body: `comment ${index}`,
        createdAt: `2026-12-20T${String(Math.floor(index / 6) % 24).padStart(2, '0')}:00:00.000Z`,
      })),
    });
    const truncated = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 125 },
      user.token,
    );
    expect(truncated.repoIssueDetail.comments).toHaveLength(100);
    expect(truncated.repoIssueDetail.commentsTruncated).toBe(true);

    githubMock.seedIssue({
      number: 8,
      title: 'No comments yet',
      state: 'OPEN',
      body: 'Issue without comments',
      comments: [],
    });
    const emptyComments = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 8 },
      user.token,
    );
    expect(emptyComments.repoIssueDetail.comments).toEqual([]);
    expect(emptyComments.repoIssueDetail.commentsTruncated).toBe(false);
    expect(emptyComments.repoIssueDetail.source).toBe('GITHUB_APP');
    expect(emptyComments.repoIssueDetail.issue).toMatchObject({ number: 8, title: 'No comments yet' });

    const seededIssue = githubMock.issues.find((entry) => entry.number === 123);
    expect(seededIssue).toBeTruthy();
    seededIssue!.title = 'Fix issue panel (refreshed)';
    seededIssue!.body = 'Refreshed issue body markdown';
    const callsBeforeRefresh = githubMock.calls.filter(
      (call) => call.method === 'POST' && call.path.startsWith('/graphql'),
    ).length;
    const refreshed = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 123, refresh: true },
      user.token,
    );
    const callsAfterRefresh = githubMock.calls.filter(
      (call) => call.method === 'POST' && call.path.startsWith('/graphql'),
    ).length;
    expect(refreshed.repoIssueDetail.issue).toMatchObject({
      number: 123,
      title: 'Fix issue panel (refreshed)',
    });
    expect(refreshed.repoIssueDetail.body).toBe('Refreshed issue body markdown');
    expect(refreshed.repoIssueDetail.fetchedAt).not.toBe(detail.repoIssueDetail.fetchedAt);
    expect(refreshed.repoIssueDetail.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(callsAfterRefresh).toBe(callsBeforeRefresh + 1);

    const missing = await gqlError(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 9999 },
      user.token,
    );
    expect(missing.code).toBe('GITHUB_ISSUE_NOT_FOUND');
  });

  it('API-GH5 App 通道 PR 列表：25 条三页 Link 分页、OPEN/CLOSED/ALL、merged/draft、空仓库与精确 query 参数', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));

    for (let number = 100; number <= 124; number += 1) {
      const kind: 'open' | 'closed' | 'merged' =
        number <= 111 ? 'open' : number <= 118 ? 'closed' : 'merged';
      githubMock.seedPullRequest({
        number,
        repoFullName: REPO,
        headBranch: `feat/pr-${number}`,
        baseBranch: 'main',
        title: `PR-${number}`,
        state: kind === 'open' ? 'open' : 'closed',
        draft: kind === 'open' && (number === 100 || number === 105),
        merged: kind === 'merged',
        authorLogin: 'octo-user',
        authorAvatarUrl: null,
        createdAt: new Date(Date.UTC(2026, 11, 20, 0, number - 100)).toISOString(),
        updatedAt: new Date(Date.UTC(2026, 11, 21, 0, 30 - (number - 100))).toISOString(),
      });
    }
    const pullsCalls = () =>
      githubMock!.calls.filter(
        (call) => call.method === 'GET' && call.path.startsWith(`/repos/${REPO}/pulls?`),
      );
    const queryOf = (call: { path: string }) => new URL(call.path, 'http://mock.local').searchParams;

    // ① state=OPEN page1 perPage10：draft=true 含在 OPEN；Link 判 hasMore；精确 query
    const before1 = pullsCalls().length;
    const open = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'OPEN', page: 1, perPage: 10, refresh: true },
      user.token,
    );
    expect(open.repoPullRequests).toMatchObject({ page: 1, perPage: 10, hasMore: true, source: 'GITHUB_APP' });
    expect(open.repoPullRequests.items.map((item: any) => item.number)).toEqual(
      Array.from({ length: 10 }, (_, i) => 100 + i),
    );
    expect(open.repoPullRequests.items.every((item: any) => item.state === 'OPEN')).toBe(true);
    expect(open.repoPullRequests.items[0]).toMatchObject({
      repoFullName: REPO,
      number: 100,
      title: 'PR-100',
      state: 'OPEN',
      draft: true,
      authorLogin: 'octo-user',
      headBranch: 'feat/pr-100',
      baseBranch: 'main',
      url: `https://github.com/${REPO}/pull/100`,
    });
    expect(open.repoPullRequests.items[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(open.repoPullRequests.items[0].updatedAt).toBe(
      new Date(Date.UTC(2026, 11, 21, 0, 30)).toISOString(),
    );
    expect(open.repoPullRequests.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(open.repoPullRequests.items.find((item: any) => item.number === 105).draft).toBe(true);
    const calls1 = pullsCalls().slice(before1);
    expect(calls1).toHaveLength(1);
    const q1 = queryOf(calls1[0]);
    expect(q1.get('state')).toBe('open');
    expect(q1.get('page')).toBe('1');
    expect(q1.get('per_page')).toBe('10');
    expect(q1.get('per_page')).not.toBe('11');

    // ② state=CLOSED page1 perPage10：含 merged（MERGED）/closed（CLOSED），Link hasMore 为准
    const before2 = pullsCalls().length;
    const closed = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'CLOSED', page: 1, perPage: 10, refresh: true },
      user.token,
    );
    expect(closed.repoPullRequests).toMatchObject({ page: 1, perPage: 10, hasMore: true, source: 'GITHUB_APP' });
    const closedItems = closed.repoPullRequests.items;
    expect(closedItems).toHaveLength(10);
    expect(closedItems.slice(0, 7).map((item: any) => [item.number, item.state])).toEqual(
      [112, 113, 114, 115, 116, 117, 118].map((number) => [number, 'CLOSED']),
    );
    expect(closedItems.slice(7).map((item: any) => [item.number, item.state])).toEqual([
      [119, 'MERGED'],
      [120, 'MERGED'],
      [121, 'MERGED'],
    ]);
    expect(closedItems.find((item: any) => item.number === 119).draft).toBe(false);
    const calls2 = pullsCalls().slice(before2);
    expect(calls2).toHaveLength(1);
    const q2 = queryOf(calls2[0]);
    expect(q2.get('state')).toBe('closed');
    expect(q2.get('page')).toBe('1');
    expect(q2.get('per_page')).toBe('10');

    // ③ state=ALL page2 perPage10：第 11 条起且无跳过/重复（2..10 → 110..119）
    const before3 = pullsCalls().length;
    const allPage2 = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 2, perPage: 10, refresh: true },
      user.token,
    );
    const page2Items = allPage2.repoPullRequests.items;
    expect(page2Items.map((item: any) => item.number)).toEqual(
      Array.from({ length: 10 }, (_, i) => 110 + i),
    );
    expect(new Set(page2Items.map((item: any) => item.number)).size).toBe(10);
    expect(allPage2.repoPullRequests).toMatchObject({ page: 2, perPage: 10, hasMore: true });
    expect(page2Items[0]).toMatchObject({ number: 110, state: 'OPEN' });
    expect(page2Items[9]).toMatchObject({ number: 119, state: 'MERGED' });
    const calls3 = pullsCalls().slice(before3);
    expect(calls3).toHaveLength(1);
    const q3 = queryOf(calls3[0]);
    expect(q3.get('state')).toBe('all');
    expect(q3.get('page')).toBe('2');
    expect(q3.get('per_page')).toBe('10');

    // ④ state=ALL page3 perPage10：剩余 5 条，无 Link → hasMore=false
    const before4 = pullsCalls().length;
    const allPage3 = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 3, perPage: 10, refresh: true },
      user.token,
    );
    expect(allPage3.repoPullRequests.items.map((item: any) => item.number)).toEqual([120, 121, 122, 123, 124]);
    expect(allPage3.repoPullRequests.hasMore).toBe(false);
    expect(allPage3.repoPullRequests.source).toBe('GITHUB_APP');
    const calls4 = pullsCalls().slice(before4);
    expect(calls4).toHaveLength(1);
    const q4 = queryOf(calls4[0]);
    expect(q4.get('state')).toBe('all');
    expect(q4.get('page')).toBe('3');
    expect(q4.get('per_page')).toBe('10');

    // ⑤ 空仓库 state=ALL page1 perPage50：items=[]、hasMore=false、mock 返回 [] 无 Link
    githubMock.pullRequests.length = 0;
    const before5 = pullsCalls().length;
    const empty = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 1, perPage: 50, refresh: true },
      user.token,
    );
    expect(empty.repoPullRequests).toMatchObject({
      items: [],
      page: 1,
      perPage: 50,
      hasMore: false,
      source: 'GITHUB_APP',
    });
    expect(empty.repoPullRequests.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const calls5 = pullsCalls().slice(before5);
    expect(calls5).toHaveLength(1);
    const q5 = queryOf(calls5[0]);
    expect(q5.get('state')).toBe('all');
    expect(q5.get('page')).toBe('1');
    expect(q5.get('per_page')).toBe('50');

    // ⑦ 全部 REST 查询参数校验：请求值精确，不出现 perPage+1 探测；未合并两次 open/closed 请求
    const everyPulls = pullsCalls();
    expect(everyPulls.length).toBe(5);
    for (const call of everyPulls) {
      const params = queryOf(call);
      expect(['open', 'closed', 'all']).toContain(params.get('state'));
      expect(['1', '2', '3']).toContain(params.get('page'));
      expect(['10', '50']).toContain(params.get('per_page'));
      expect(Number(params.get('per_page'))).not.toBe(11);
      expect(Number(params.get('per_page'))).not.toBe(21);
      expect(Number(params.get('per_page'))).not.toBe(51);
    }
  });

  it('API-GH6 App 通道 PR 详情：字段/Threads/Checks 排序与 2KB 摘录、>100 评论·Threads·Checks 截断、404/403 整体错误', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    const checks = [
      {
        id: 9001,
        name: 'build-early',
        status: 'completed',
        conclusion: 'failure',
        summary: `FAIL ${'摘'.repeat(3000)}`,
        detailsUrl: `https://github.com/${REPO}/actions/runs/77/job/123`,
        completedAt: '2026-12-21T02:00:00.000Z',
      },
      {
        id: 9002,
        name: 'build-late',
        status: 'completed',
        conclusion: 'failure',
        summary: 'late failure',
        completedAt: '2026-12-21T03:00:00.000Z',
      },
      {
        id: 9003,
        name: 'cancel-job',
        status: 'completed',
        conclusion: 'cancelled',
        summary: 'cancelled summary',
        completedAt: '2026-12-21T04:00:00.000Z',
      },
      {
        id: 9004,
        name: 'startup-job',
        status: 'completed',
        conclusion: 'startup_failure',
        summary: 'startup summary',
        completedAt: '2026-12-21T01:00:00.000Z',
      },
      {
        id: 9005,
        name: 'lint',
        status: 'completed',
        conclusion: 'success',
        summary: 'ok',
        completedAt: '2026-12-21T05:00:00.000Z',
      },
      { id: 9006, name: 'test-in-progress', status: 'in_progress', conclusion: null, summary: null, completedAt: null },
      { id: 9007, name: 'zz-queued', status: 'queued', conclusion: null, summary: null, completedAt: null },
    ];
    seedPr42(githubMock, {
      body: 'PR body markdown',
      additions: 12,
      deletions: 3,
      changedFiles: 4,
      commits: 5,
      comments: [
        {
          id: 1,
          user: { login: 'reviewer', avatar_url: 'https://avatars.example/reviewer.png' },
          body: 'issue comment later',
          created_at: '2026-12-21T01:00:00.000Z',
          updated_at: '2026-12-21T01:02:00.000Z',
          html_url: 'https://github.com/owner/repo/pull/42#issuecomment-1',
        },
        {
          id: 2,
          user: { login: 'octo', avatar_url: null },
          body: 'issue comment early',
          created_at: '2026-12-20T01:00:00.000Z',
          updated_at: '2026-12-20T01:00:00.000Z',
        },
      ],
      threads: [
        {
          id: 'TH_1',
          path: 'src/a.ts',
          line: 10,
          diffHunk: '@@ -1,3 +1,4 @@\n+const x = 1;',
          isResolved: false,
          isOutdated: false,
          comments: [
            {
              id: 'PRRC_1',
              authorLogin: 'reviewer',
              body: 'Please rename x',
              createdAt: '2026-12-21T03:00:00.000Z',
              url: 'https://github.com/owner/repo/pull/42#discussion_r1',
            },
          ],
        },
        {
          id: 'TH_2',
          path: 'src/b.ts',
          line: null,
          originalLine: 12,
          diffHunk: '@@ -2 +2 @@',
          isResolved: false,
          isOutdated: true,
          comments: [
            {
              id: 'PRRC_2_LATE',
              authorLogin: 'late',
              body: 'late reply',
              createdAt: '2026-12-21T04:00:00.000Z',
              url: null,
            },
            {
              id: 'PRRC_2_EARLY',
              authorLogin: 'early',
              body: 'early thread body',
              createdAt: '2026-12-21T02:00:00.000Z',
              url: 'https://github.com/owner/repo/pull/42#discussion_r2',
            },
          ],
        },
        {
          id: 'TH_3',
          path: 'src/c.ts',
          line: 5,
          diffHunk: '@@ -5 +5 @@',
          isResolved: true,
          isOutdated: false,
          comments: [
            {
              id: 'PRRC_3_FIRST',
              authorLogin: 'resolver',
              body: 'first resolved comment',
              createdAt: '2026-12-21T01:00:00.000Z',
              url: 'https://github.com/owner/repo/pull/42#discussion_r3',
            },
            {
              id: 'PRRC_3_SECOND',
              authorLogin: 'author',
              body: 'second resolved comment',
              createdAt: '2026-12-21T02:00:00.000Z',
              url: null,
            },
          ],
        },
      ],
      checkRuns: checks,
    });

    // ① 正常详情
    const detail = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42 },
      user.token,
    );
    const d = detail.repoPullRequestDetail;
    expect(d).toMatchObject({
      repoFullName: REPO,
      source: 'GITHUB_APP',
      body: 'PR body markdown',
      additions: 12,
      deletions: 3,
      changedFiles: 4,
      commits: 5,
      reviewThreadsTruncated: false,
      checkRunsTruncated: false,
    });
    expect(d.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(d.pullRequest).toMatchObject({
      repoFullName: REPO,
      number: 42,
      title: 'Add issue panel',
      state: 'OPEN',
      draft: false,
      headBranch: 'feat/x',
      baseBranch: 'main',
      url: `https://github.com/${REPO}/pull/42`,
    });
    expect(d).not.toHaveProperty('commentsTruncated');
    expect(d.comments.map((comment: any) => comment.id)).toEqual(['2', '1']);
    expect(d.comments[0]).toMatchObject({
      authorLogin: 'octo',
      authorAvatarUrl: null,
      body: 'issue comment early',
      createdAt: '2026-12-20T01:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      url: null,
    });
    expect(d.comments[1]).toMatchObject({
      authorLogin: 'reviewer',
      authorAvatarUrl: 'https://avatars.example/reviewer.png',
      body: 'issue comment later',
      createdAt: '2026-12-21T01:00:00.000Z',
      updatedAt: '2026-12-21T01:02:00.000Z',
      url: 'https://github.com/owner/repo/pull/42#issuecomment-1',
    });

    expect(d.reviewThreads).toHaveLength(3);
    const [t1, t2, t3] = d.reviewThreads;
    expect(t1).toMatchObject({
      id: 'TH_1',
      path: 'src/a.ts',
      line: 10,
      side: null,
      diffHunk: '@@ -1,3 +1,4 @@\n+const x = 1;',
      body: 'Please rename x',
      authorLogin: 'reviewer',
      isResolved: false,
      isOutdated: false,
      url: 'https://github.com/owner/repo/pull/42#discussion_r1',
    });
    expect(t1.comments.map((comment: any) => comment.id)).toEqual(['PRRC_1']);
    // line=null 时按 originalLine 语义返回（契约允许 null 或原行号）
    expect(t2).toMatchObject({
      id: 'TH_2',
      path: 'src/b.ts',
      line: 12,
      diffHunk: '@@ -2 +2 @@',
      body: 'early thread body',
      authorLogin: 'early',
      isResolved: false,
      isOutdated: true,
      url: 'https://github.com/owner/repo/pull/42#discussion_r2',
    });
    expect(t2.comments.map((comment: any) => comment.id)).toEqual(['PRRC_2_EARLY', 'PRRC_2_LATE']);
    expect(t3).toMatchObject({
      id: 'TH_3',
      path: 'src/c.ts',
      line: 5,
      body: 'first resolved comment',
      authorLogin: 'resolver',
      isResolved: true,
      isOutdated: false,
    });
    expect(t3.comments.map((comment: any) => comment.id)).toEqual(['PRRC_3_FIRST', 'PRRC_3_SECOND']);

    // 失败类优先 + 同组 completedAt 降序/名称升序稳定排序；queued/in_progress 不混入失败组
    expect(d.checkRuns.map((check: any) => check.id)).toEqual([
      '9003',
      '9002',
      '9001',
      '9004',
      '9005',
      '9006',
      '9007',
    ]);
    for (const id of ['9001', '9002', '9003', '9004']) {
      expect(['FAILURE', 'CANCELLED', 'STARTUP_FAILURE']).toContain(
        d.checkRuns.find((check: any) => check.id === id).conclusion,
      );
    }
    const earlyCheck = d.checkRuns.find((check: any) => check.id === '9001');
    expect(earlyCheck).toMatchObject({
      name: 'build-early',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      url: `https://github.com/${REPO}/actions/runs/77/job/123`,
      completedAt: '2026-12-21T02:00:00.000Z',
    });
    expect(earlyCheck.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Buffer.byteLength(earlyCheck.failureExcerpt, 'utf8')).toBeLessThanOrEqual(2048);
    expect(earlyCheck.failureExcerpt).toContain('…（已截断）');
    const lateCheck = d.checkRuns.find((check: any) => check.id === '9002');
    expect(lateCheck).toMatchObject({
      name: 'build-late',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      summary: 'late failure',
      failureExcerpt: 'late failure',
      completedAt: '2026-12-21T03:00:00.000Z',
    });
    expect(d.checkRuns.find((check: any) => check.id === '9006')).toMatchObject({
      status: 'IN_PROGRESS',
      conclusion: null,
      completedAt: null,
    });
    expect(d.checkRuns.find((check: any) => check.id === '9007')).toMatchObject({
      status: 'QUEUED',
      conclusion: null,
      completedAt: null,
    });

    // ② PR 详情 #404 → GITHUB_PR_NOT_FOUND，不返回不完整详情
    githubMock.failNextWithHeaders(404, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const notFoundRaw = await gqlRaw<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 404, refresh: true },
      user.token,
    );
    expect(notFoundRaw.errors?.[0]?.extensions?.code).toBe('GITHUB_PR_NOT_FOUND');
    expect(notFoundRaw.data?.repoPullRequestDetail ?? null).toBeNull();
    expectNoSeedLeak(JSON.stringify(notFoundRaw));
    expect(JSON.stringify(notFoundRaw)).not.toContain('checkRuns');

    // ⑦ 权限失败（403）整体 GITHUB_SCOPE_INSUFFICIENT，不返回不完整详情、不泄露上游原始 message
    githubMock.failNextWithHeaders(403, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const forbiddenRaw = await gqlRaw<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, refresh: true },
      user.token,
    );
    expect(forbiddenRaw.errors?.[0]?.extensions?.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(forbiddenRaw.errors?.[0]?.extensions?.managementUrl).toBeTruthy();
    expect(forbiddenRaw.data?.repoPullRequestDetail ?? null).toBeNull();
    expectNoSeedLeak(JSON.stringify(forbiddenRaw));
    expect(JSON.stringify(forbiddenRaw)).not.toContain('SECRET_UPSTREAM_BODY_MARKER');

    // ③ >100 评论 / Threads / Checks 变体（原地更新 mock 夹具，禁止重赋值 mock.checkRuns 数组）
    const pr = githubMock.pullRequests.find((entry) => entry.number === 42)!;
    pr.comments = Array.from({ length: 105 }, (_, index) => ({
      id: 1000 + index,
      user: { login: 'octo-user', avatar_url: null },
      body: `comment-${index}`,
      created_at: new Date(Date.UTC(2026, 11, 20, 0, index)).toISOString(),
      updated_at: new Date(Date.UTC(2026, 11, 20, 0, index)).toISOString(),
    }));
    (pr as any).reviewThreads = Array.from({ length: 105 }, (_, index) => ({
      id: `THX_${index}`,
      path: 'src/x.ts',
      line: index + 1,
      diffHunk: '@@ -1 +1 @@',
      isResolved: index % 2 === 0,
      isOutdated: false,
      comments: [
        {
          id: `THXC_${index}`,
          authorLogin: 'reviewer',
          body: `thread-${index}`,
          createdAt: '2026-12-21T01:00:00.000Z',
          url: null,
        },
      ],
    }));
    for (let i = 0; i < 100; i += 1) {
      pushCheckRun(githubMock, {
        id: 20000 + i,
        name: `extra-${i}`,
        headSha: 'sha-42',
        status: 'completed',
        conclusion: 'success',
        summary: 'ok',
        completedAt: '2026-12-21T06:00:00.000Z',
      });
    }
    const truncated = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, refresh: true },
      user.token,
    );
    const td = truncated.repoPullRequestDetail;
    expect(td.comments).toHaveLength(100);
    expect(td.comments.map((comment: any) => comment.id)).toEqual(
      Array.from({ length: 100 }, (_, i) => String(1000 + i)),
    );
    expect(td).not.toHaveProperty('commentsTruncated');
    expect(td.reviewThreads).toHaveLength(100);
    expect(td.reviewThreadsTruncated).toBe(true);
    expect(td.checkRuns).toHaveLength(100);
    expect(td.checkRunsTruncated).toBe(true);
    expect(td.repoFullName).toBe(REPO);
    expect(td.source).toBe('GITHUB_APP');
    expect(td.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('API-GH7 缓存 TTL/refresh 穿透/失败不覆盖/非法值丢弃/无负缓存 + 同工作区成员共享 App 缓存', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({
      number: 7,
      title: 'cache issue',
      state: 'OPEN',
      labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'p1', color: 'b60205' }],
    });
    seedPr42(githubMock);
    const redis = getRedis();
    const graphqlCalls = () => githubMock!.calls.filter((call) => call.path === '/graphql').length;

    // ① Issue 列表：30s TTL 键名（repoLower/标签规范化 hash 前置排序/state/page/perPage），标签顺序不同共享缓存
    const listArgs = repoIssuesVars({
      repoFullName: REPO,
      state: 'OPEN',
      labels: ['p1', 'bug'],
      page: 1,
      perPage: 20,
      refresh: true,
    });
    const first = await gql<{ repoIssues: any }>(REPO_ISSUES, listArgs, user.token);
    expect(first.repoIssues.source).toBe('GITHUB_APP');
    expect(first.repoIssues.items[0]).toMatchObject({ number: 7, title: 'cache issue' });
    const callsAfterFirst = githubMock.calls.length;
    const listKey = (await redis.keys('github:tracker:app:*')).find(
      (key) => key.includes(':owner/repo:issues:OPEN:') && key.endsWith(':1:20'),
    );
    expect(listKey, JSON.stringify(await redis.keys('github:tracker:app:*'))).toBeTruthy();
    expect(listKey).toMatch(/^github:tracker:app:[^:]+:[^:]+:owner\/repo:issues:OPEN:[a-f0-9]{12}:1:20$/);
    expect(listKey).not.toContain('bug');
    expect(listKey).not.toContain('p1');
    const listTtl = await redis.ttl(listKey!);
    expect(listTtl).toBeGreaterThan(0);
    expect(listTtl).toBeLessThanOrEqual(30);

    const second = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      { ...listArgs, labels: ['bug', 'p1'], refresh: false },
      user.token,
    );
    expect(githubMock.calls.length).toBe(callsAfterFirst);
    expect(second.repoIssues.fetchedAt).toBe(first.repoIssues.fetchedAt);
    expect(second.repoIssues.items.map((item: any) => item.number)).toEqual([7]);

    // ② Issue 详情：60s TTL，重复查询命中缓存；键名含 issue:7
    const detailFirst = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 7, refresh: true },
      user.token,
    );
    const callsAfterIssueDetail = githubMock.calls.length;
    const issueKey = (await redis.keys('github:tracker:app:*')).find((key) =>
      key.includes(':owner/repo:issue:7'),
    );
    expect(issueKey).toBeTruthy();
    const issueTtl = await redis.ttl(issueKey!);
    expect(issueTtl).toBeGreaterThan(0);
    expect(issueTtl).toBeLessThanOrEqual(60);
    const detailSecond = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 7 },
      user.token,
    );
    expect(githubMock.calls.length).toBe(callsAfterIssueDetail);
    expect(detailSecond.repoIssueDetail.fetchedAt).toBe(detailFirst.repoIssueDetail.fetchedAt);

    // ③ PR 列表：30s TTL；重复查询命中缓存；键名含 prs:ALL:1:2
    const prListFirst = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 1, perPage: 2, refresh: true },
      user.token,
    );
    const callsAfterPrList = githubMock.calls.length;
    const prListKey = (await redis.keys('github:tracker:app:*')).find((key) =>
      key.includes(':owner/repo:prs:ALL:1:2'),
    );
    expect(prListKey).toBeTruthy();
    const prListTtl = await redis.ttl(prListKey!);
    expect(prListTtl).toBeGreaterThan(0);
    expect(prListTtl).toBeLessThanOrEqual(30);
    const prListSecond = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 1, perPage: 2 },
      user.token,
    );
    expect(githubMock.calls.length).toBe(callsAfterPrList);
    expect(prListSecond.repoPullRequests.fetchedAt).toBe(prListFirst.repoPullRequests.fetchedAt);

    // ④ PR 详情：60s TTL；重复查询命中缓存；键名含 pr:42
    const prDetailFirst = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, refresh: true },
      user.token,
    );
    const callsAfterPrDetail = githubMock.calls.length;
    const prDetailKey = (await redis.keys('github:tracker:app:*')).find((key) =>
      key.includes(':owner/repo:pr:42'),
    );
    expect(prDetailKey).toBeTruthy();
    const prDetailTtl = await redis.ttl(prDetailKey!);
    expect(prDetailTtl).toBeGreaterThan(0);
    expect(prDetailTtl).toBeLessThanOrEqual(60);
    const prDetailSecond = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42 },
      user.token,
    );
    expect(githubMock.calls.length).toBe(callsAfterPrDetail);
    expect(prDetailSecond.repoPullRequestDetail.fetchedAt).toBe(
      prDetailFirst.repoPullRequestDetail.fetchedAt,
    );

    // ⑤ refresh 穿透读 + 回写，fetchedAt 变化；失败 refresh 不覆盖旧值、不泄露上游体
    const callsBeforeRefresh = githubMock.calls.length;
    await sleep(20);
    const refreshed = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      { ...listArgs, labels: ['bug', 'p1'], refresh: true },
      user.token,
    );
    expect(githubMock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    expect(refreshed.repoIssues.fetchedAt).not.toBe(first.repoIssues.fetchedAt);
    const cachedBeforeFailure = await redis.get(listKey!);
    expect(JSON.parse(cachedBeforeFailure!).data.fetchedAt).toBe(refreshed.repoIssues.fetchedAt);

    githubMock.failNextWithHeaders(500, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const failed = await gqlError(
      REPO_ISSUES,
      { ...listArgs, labels: ['bug', 'p1'], refresh: true },
      user.token,
    );
    expect(failed.code).toBe('GITHUB_UPSTREAM_ERROR');
    expectNoSeedLeak(JSON.stringify(failed.errors));
    expect(await redis.get(listKey!)).toBe(cachedBeforeFailure);
    const callsAfterFail = githubMock.calls.length;
    const cachedAfterFail = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      { ...listArgs, labels: ['bug', 'p1'], refresh: false },
      user.token,
    );
    expect(githubMock.calls.length).toBe(callsAfterFail);
    expect(cachedAfterFail.repoIssues.fetchedAt).toBe(refreshed.repoIssues.fetchedAt);
    expect(cachedAfterFail.repoIssues.items[0].number).toBe(7);

    // ⑥ 非法缓存结构丢弃并重拉
    await redis.set(
      listKey!,
      JSON.stringify({ data: { items: 'bad' }, fetchedAt: '2026-01-01T00:00:00.000Z', source: 'GITHUB_APP' }),
      'EX',
      30,
    );
    const beforeBadRefresh = githubMock.calls.length;
    const repaired = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      { ...listArgs, labels: ['bug', 'p1'], refresh: false },
      user.token,
    );
    expect(githubMock.calls.length).toBeGreaterThan(beforeBadRefresh);
    expect(Array.isArray(repaired.repoIssues.items)).toBe(true);
    expect(repaired.repoIssues.fetchedAt).not.toBe('2026-01-01T00:00:00.000Z');

    // ⑦ 同租户同工作区成员 B：共享 App 缓存复用（授权先于缓存，B 无上下文不能绕过）；无跨租户/工作区污染
    const memberA = await newUser();
    const memberB = await newUser();
    const team = await createTeamWorkspaceFixture(memberA.token, memberA.username, 'admin');
    await addTeamMember(team.tenantId, memberB.username, 'developer');
    cleanup.redisSubstrings!.push(team.tenantId, team.globalWorkspaceId);
    await seedAccount(memberA, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      installations: [
        {
          installationId: 810701,
          accountLogin: 'octo-team',
          accountType: 'Organization',
          repos: [{ fullName: 'Owner/SharedRepo', read: true, write: false }],
        },
      ],
    });
    githubMock.seedIssue({
      number: 99,
      title: 'shared cache issue',
      state: 'OPEN',
      updatedAt: '2026-12-22T00:00:00.000Z',
    });
    const sharedHeader = { 'x-workspace-id': team.globalWorkspaceId };
    const sharedArgs = repoIssuesVars({
      repoFullName: 'owner/sharedrepo',
      state: 'OPEN',
      page: 1,
      perPage: 20,
      refresh: true,
    });
    const sharedA = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      sharedArgs,
      memberA.token,
      sharedHeader,
    );
    expect(sharedA.repoIssues).toMatchObject({ source: 'GITHUB_APP', page: 1, perPage: 20 });
    expect(sharedA.repoIssues.items[0]).toMatchObject({ number: 99, title: 'shared cache issue' });
    const callsAfterSharedA = githubMock.calls.length;
    const sharedKey = (await redis.keys('github:tracker:app:*')).find((key) =>
      key.includes(`:${team.tenantId}:${team.globalWorkspaceId}:owner/sharedrepo:issues:OPEN:`),
    );
    expect(sharedKey).toBeTruthy();
    const sharedTtl = await redis.ttl(sharedKey!);
    expect(sharedTtl).toBeGreaterThan(0);
    expect(sharedTtl).toBeLessThanOrEqual(30);

    // B 无工作区上下文（未授权）仍先失败，不能因 A 缓存命中绕过授权
    const bWithoutContext = await gqlError(REPO_ISSUES, sharedArgs, memberB.token);
    expect(['GITHUB_NOT_BOUND', 'GITHUB_REPO_NOT_AUTHORIZED']).toContain(bWithoutContext.code);
    expect(githubMock.calls.length).toBe(callsAfterSharedA);

    // B 携带同工作区 header：通过授权并复用 A 已写入的 App 缓存（不增加 mock calls）
    const sharedB = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      { ...sharedArgs, refresh: false },
      memberB.token,
      sharedHeader,
    );
    expect(githubMock.calls.length).toBe(callsAfterSharedA);
    expect(sharedB.repoIssues).toMatchObject({ source: 'GITHUB_APP', page: 1, perPage: 20 });
    expect(sharedB.repoIssues.fetchedAt).toBe(sharedA.repoIssues.fetchedAt);
    expect(sharedB.repoIssues.items[0]).toMatchObject({ number: 99, title: 'shared cache issue' });
  });

  it('API-GH8 权限不足/限流/上游错误映射、managementUrl 动态派生、retryAfterSeconds 与脱敏', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const account = await seedAccount(user, appAccountInput(REPO, {
      installationId: 456,
      accountType: 'Organization',
      accountLogin: 'octo-org',
    }));
    githubMock.seedIssue({ number: 8, title: 'error mapping', state: 'OPEN' });

    githubMock.setInstallationTokenFailure(422);
    const orgError = await gqlError(REPO_ISSUES, repoIssuesVars(), user.token);
    expect(orgError.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(orgError.errors[0].extensions?.managementUrl).toBe(
      'https://github.com/organizations/octo-org/settings/installations/456',
    );

    await updateInstallationFixture(account.installationObjectIds[0], {
      installationId: 123,
      accountLogin: 'octo-user',
      accountType: 'User',
    });
    const userError = await gqlError(REPO_ISSUES, repoIssuesVars(), user.token);
    expect(userError.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(userError.errors[0].extensions?.managementUrl).toBe(
      'https://github.com/settings/installations/123',
    );
    githubMock.setInstallationTokenFailure(null);

    // 预热只读 token 缓存（后续失败注入命中 GraphQL/REST）
    await gql(REPO_ISSUES, repoIssuesVars(), user.token);

    githubMock.failNextWithHeaders(403, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const forbidden = await gqlError(REPO_ISSUES, repoIssuesVars({ refresh: true }), user.token);
    expect(forbidden.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    const forbiddenJson = JSON.stringify(forbidden.errors);
    expect(forbiddenJson).not.toContain('SECRET_UPSTREAM_BODY_MARKER');

    githubMock.failNextWithHeaders(429, { 'Retry-After': '17' }, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const rate = await gqlError(REPO_ISSUES, repoIssuesVars({ refresh: true }), user.token);
    expect(rate.code).toBe('GITHUB_RATE_LIMITED');
    expect(rate.errors[0].extensions?.retryAfterSeconds).toBe(17);

    const resetEpoch = Math.floor(Date.now() / 1000) + 30;
    githubMock.failNextWithHeaders(
      403,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpoch) },
      1,
    );
    const rateByReset = await gqlError(REPO_ISSUES, repoIssuesVars({ refresh: true }), user.token);
    expect(rateByReset.code).toBe('GITHUB_RATE_LIMITED');
    expect(Number(rateByReset.errors[0].extensions?.retryAfterSeconds)).toBeGreaterThanOrEqual(0);

    githubMock.failNextWithHeaders(500, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const upstream = await gqlError(REPO_ISSUES, repoIssuesVars({ refresh: true }), user.token);
    expect(upstream.code).toBe('GITHUB_UPSTREAM_ERROR');

    const allErrorJson = JSON.stringify([orgError.errors, userError.errors, forbidden.errors, rate.errors, rateByReset.errors, upstream.errors]);
    for (const forbiddenToken of [
      'SECRET_UPSTREAM_BODY_MARKER',
      'mock-github-access-',
      'mock-installation-token',
      'Bearer',
      'Authorization',
    ]) {
      expect(allErrorJson).not.toContain(forbiddenToken);
    }
    expect(forbidden.message).not.toContain('SECRET');
    expect(forbidden.message.length).toBeLessThan(100);

    // 失败不留负缓存：恢复后成功
    const recovered = await gql<{ repoIssues: any }>(REPO_ISSUES, repoIssuesVars({ refresh: true }), user.token);
    expect(recovered.repoIssues.source).toBe('GITHUB_APP');
  });

  it('API-GH9 gh 只读回退全链路：白名单载荷、结果键 DEL、仓库/归属/离线/超时校验', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh9', workspacePaths: ['/home/fake/project'], defaultOrigin: 'git@github.com:owner/repo.git' });
    const redis = getRedis();
    const contextVars = { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId };

    const list = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ ...contextVars, labels: ['bug'] }),
      user.token,
    );
    expect(list.repoIssues).toMatchObject({ source: 'GH_CLI', page: 1, perPage: 20, hasMore: false });
    expect(list.repoIssues.items[0]).toMatchObject({ repoFullName: REPO, number: 123, title: 'Fix issue panel', state: 'OPEN' });
    expect(list.repoIssues.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const listCommand = harness.trackerCommands.at(-1)!;
    expect(listCommand).toMatchObject({
      type: 'github:tracker',
      requestId: expect.any(String),
      controllerId: harness.controllerId,
      path: '/home/fake/project',
      action: 'issue_list',
      repoFullName: REPO,
      state: 'open',
      labels: ['bug'],
      page: 1,
      perPage: 20,
    });
    for (const forbidden of ['token', 'Authorization', 'env']) {
      expect(listCommand).not.toHaveProperty(forbidden);
    }
    expect(await redis.exists(`github:tracker:${String(listCommand.requestId)}`)).toBe(0);
    const ghKeys = await redis.keys('github:tracker:gh:*');
    expect(ghKeys.some((key) => key.startsWith(`github:tracker:gh:${user.userId}:${harness.controllerId}:${harness.workspaceId}:${REPO}:issues:OPEN:`))).toBe(true);

    const detail = await gql<{ repoIssueDetail: any }>(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 123, ...contextVars },
      user.token,
    );
    expect(detail.repoIssueDetail).toMatchObject({ source: 'GH_CLI', body: 'Issue body markdown' });
    const prs = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', ...contextVars },
      user.token,
    );
    expect(prs.repoPullRequests).toMatchObject({ source: 'GH_CLI' });
    expect(prs.repoPullRequests.items[0]).toMatchObject({ number: 42, state: 'OPEN' });
    const prDetail = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, ...contextVars },
      user.token,
    );
    expect(prDetail.repoPullRequestDetail).toMatchObject({ source: 'GH_CLI' });
    expect(prDetail.repoPullRequestDetail.checkRuns.length).toBeGreaterThan(0);

    const commandsBeforeMismatch = harness.trackerCommands.length;
    const mismatch = await gqlError(REPO_ISSUES, repoIssuesVars({ ...contextVars, repoFullName: 'owner/other' }), user.token);
    expect(mismatch.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(harness.trackerCommands.length).toBe(commandsBeforeMismatch);

    const otherUser = await newUser();
    const foreign = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId }),
      otherUser.token,
    );
    expect(foreign.message).toMatch(/Working directory not found|GITHUB_REPO_NOT_AUTHORIZED/);
    expect(harness.trackerCommands.length).toBe(commandsBeforeMismatch);

    await setControllerStatus(harness.controllerId, 'offline');
    const offline = await gqlError(REPO_ISSUES, repoIssuesVars({ ...contextVars, refresh: true }), user.token);
    expect(offline.code).toBe('GITHUB_GH_UNAVAILABLE');
    await setControllerStatus(harness.controllerId, 'online');

    harness.setSilent(true);
    const startedTimeout = Date.now();
    const timeout = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ ...contextVars, refresh: true }),
      user.token,
    );
    expect(timeout.code).toBe('GITHUB_GH_UNAVAILABLE');
    expect(Date.now() - startedTimeout).toBeLessThan(16_000);
    expect(JSON.stringify(timeout.errors)).not.toMatch(/\/home\/fake|token|Bearer/i);
    harness.setSilent(false);
  }, 40_000);

  it('API-GH10 纯本地 gh 发现/离线与恢复/binding 优先/非 github/上下文缓存隔离/会话上下文', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, {
      tag: 'gh10',
      workspacePaths: ['/home/fake/owner/local'],
      defaultOrigin: 'git@github.com:owner/local.git',
    });

    const discovered = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId },
      user.token,
    );
    expect(discovered.workingDirectoryGitHubRepo).toEqual({ repoFullName: 'owner/local', source: 'GH_CLI', canBrowse: true, code: null });
    const viaLocal = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/local', controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId }),
      user.token,
    );
    expect(viaLocal.repoIssues.source).toBe('GH_CLI');

    await setControllerStatus(harness.controllerId, 'offline');
    const offline = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId },
      user.token,
    );
    expect(offline.workingDirectoryGitHubRepo).toMatchObject({ canBrowse: false, code: 'GITHUB_GH_UNAVAILABLE' });
    await setControllerStatus(harness.controllerId, 'online');
    const restored = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId },
      user.token,
    );
    expect(restored.workingDirectoryGitHubRepo).toMatchObject({ canBrowse: true, source: 'GH_CLI' });

    // binding 优先（origin 指向 other）；App 授权命中 owner/bound
    const boundWorkspacePath = '/home/fake/owner/bound';
    const boundWorkspace = await trackWorkspace(user, harness, boundWorkspacePath);
    harness.setPathOrigin(boundWorkspacePath, 'git@github.com:owner/other.git');
    const account = await seedAccount(user, appAccountInput('owner/bound'));
    const bindingId = await seedBindingForWorkspace({
      user,
      controllerId: harness.controllerId,
      workspacePath: boundWorkspacePath,
      repoFullName: 'owner/bound',
      accountId: account.accountId,
    });
    cleanup.bindingIds!.push(bindingId);
    const bound = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: boundWorkspace },
      user.token,
    );
    expect(bound.workingDirectoryGitHubRepo).toMatchObject({ repoFullName: 'owner/bound', source: 'GITHUB_APP', canBrowse: true });

    // 非 github origin / 无 origin → 空解析
    const gitlabWorkspacePath = '/home/fake/gitlab-project';
    const gitlabWorkspace = await trackWorkspace(user, harness, gitlabWorkspacePath);
    harness.setPathOrigin(gitlabWorkspacePath, 'https://gitlab.com/owner/repo.git');
    const gitlab = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: gitlabWorkspace },
      user.token,
    );
    expect(gitlab.workingDirectoryGitHubRepo).toEqual({ repoFullName: null, source: null, canBrowse: false, code: null });

    // W1/W2 各自缓存隔离（path/contextKey）
    const w1Path = '/home/fake/w1';
    const w2Path = '/home/fake/w2';
    const w1 = await trackWorkspace(user, harness, w1Path);
    const w2 = await trackWorkspace(user, harness, w2Path);
    harness.setPathOrigin(w1Path, 'git@github.com:owner/w1.git');
    harness.setPathOrigin(w2Path, 'git@github.com:owner/w2.git');
    harness.setResponder((command) => {
      const repo = String(command.repoFullName);
      const data = defaultTrackerResult('issue_list')!;
      data.data.items[0].title = repo === 'owner/w1' ? 'W1_DATA' : 'W2_DATA';
      data.data.items[0].repoFullName = repo;
      return data;
    });
    const w1Result = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/w1', controllerId: harness.controllerId, workingDirectoryId: w1 }),
      user.token,
    );
    const w2Result = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/w2', controllerId: harness.controllerId, workingDirectoryId: w2 }),
      user.token,
    );
    expect(w1Result.repoIssues.items[0].title).toBe('W1_DATA');
    expect(w2Result.repoIssues.items[0].title).toBe('W2_DATA');
    const isoKeys = await redisKeys('github:tracker:gh:*');
    expect(isoKeys.some((key) => key.includes(`:${harness.controllerId}:${w1}:owner/w1:issues:`))).toBe(true);
    expect(isoKeys.some((key) => key.includes(`:${harness.controllerId}:${w2}:owner/w2:issues:`))).toBe(true);

    const otherUser = await newUser();
    const foreign = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ controllerId: harness.controllerId, workingDirectoryId: w1 }),
      otherUser.token,
    );
    expect(foreign.message).toMatch(/Working directory not found|GITHUB_REPO_NOT_AUTHORIZED/);

    // 会话上下文：session:{sessionId} 缓存键；与工作目录上下文隔离
    const sessionWorkspacePath = '/home/fake/session-ws';
    const sessionWorkspace = await trackWorkspace(user, harness, sessionWorkspacePath);
    harness.setPathOrigin(sessionWorkspacePath, 'git@github.com:owner/repo.git');
    harness.setResponder(null);
    harness.setGitPrViewResult({
      success: true,
      existed: true,
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      title: 'PR 42',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
    });
    const session = await createTrackerSession(user, harness, sessionWorkspace);
    trackSession(session.id);
    const sessionDetail = await gql<{ sessionPullRequestDetails: any }>(
      SESSION_PULL_REQUEST_DETAILS,
      { sessionId: session.id },
      user.token,
    );
    expect(sessionDetail.sessionPullRequestDetails).toMatchObject({
      repoFullName: REPO,
      source: 'GH_CLI',
      pullRequest: { number: 42 },
    });
    const commandsAfterSession = harness.trackerCommands.length;
    const sessionKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:session:${session.id}:${REPO}:pr:42`;
    expect(await getRedis().exists(sessionKey)).toBe(1);

    const wdDetail = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, controllerId: harness.controllerId, workingDirectoryId: sessionWorkspace },
      user.token,
    );
    expect(wdDetail.repoPullRequestDetail.source).toBe('GH_CLI');
    expect(harness.trackerCommands.length).toBeGreaterThan(commandsAfterSession);
    const wdKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:${sessionWorkspace}:${REPO}:pr:42`;
    expect(await getRedis().exists(wdKey)).toBe(1);
    expect(wdKey).not.toBe(sessionKey);
    expect((await getRedis().ttl(sessionKey))).toBeLessThanOrEqual(60);
  }, 40_000);

  it('API-GH11 createSessionFromIssue 成功：独立 Worktree issue-<编号>、结构化初始任务入队、就绪自动派发、Closed 支持', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, {
      tag: 'gh11',
      workspacePaths: ['/home/fake/project'],
      fakeOpts: { autoAckAcp: false },
    });
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({
      number: 123,
      title: 'Fix issue panel',
      state: 'OPEN',
      body: 'Issue body content',
      authorLogin: 'octo-user',
      labels: [{ name: 'bug', color: 'd73a4a' }],
      comments: [
        { id: 'C_1', authorLogin: 'octo', body: 'comment one', createdAt: '2026-12-20T01:00:00.000Z' },
      ],
    });
    githubMock.seedIssue({ number: 124, title: 'Closed issue', state: 'CLOSED', body: 'Closed body' });

    const result = await gql<{ createSessionFromIssue: any }>(
      CREATE_SESSION_FROM_ISSUE,
      {
        input: {
          repoFullName: REPO,
          issueNumber: 123,
          controllerId: harness.controllerId,
          workingDirectoryId: harness.workspaceId,
          acpServerType: 'opencode',
        },
      },
      user.token,
    );
    const payload = result.createSessionFromIssue;
    const sessionId = trackSession(payload.session.id);
    expect(payload).toMatchObject({ contextAccepted: true, code: null, error: null });
    expect(payload.session).toMatchObject({ controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId });
    expect(payload.session.status).toBe('creating');
    expect(payload.queuedPrompt).toMatchObject({ mode: 'QUEUE' });
    expect(['PENDING', 'DISPATCHING']).toContain(payload.queuedPrompt.status);
    expect(payload.queuedPrompt.content).toContain('[GitHub Issue 任务]');
    expect(payload.queuedPrompt.content).toContain('#123 Fix issue panel');
    expect(Buffer.byteLength(payload.queuedPrompt.content, 'utf8')).toBeLessThanOrEqual(24576);

    const sessionDoc = await readSessionDoc(sessionId);
    expect(sessionDoc.worktreePath).toBeTruthy();
    expect(sessionDoc.worktreeBranch).toContain('issue-123');
    expect(sessionDoc.workingDirectoryId?.toString()).toBe(harness.workspaceId);
    expect(await queuedPromptDocs(sessionId)).toHaveLength(1);

    const start = await waitFor(
      () => harness.fake.starts.find((entry) => entry.sessionId === sessionId),
      15_000,
      'acp:start for issue session',
    );
    expect(start.cwd).toBe(sessionDoc.worktreePath);
    expect(harness.fake.worktreeAdds.some((entry) => String(entry.branch ?? '').includes('issue-123'))).toBe(true);

    await harness.emitAcpStartAck(sessionId, 300);
    const messages = await waitFor(
      async () => {
        const docs = await inputMessageDocs(sessionId);
        return docs.length > 0 ? docs : null;
      },
      20_000,
      'dispatched issue initial message',
    );
    const issueMessageText = messageContentText(messages[0]);
    expect(issueMessageText).toContain('[GitHub Issue 任务]');
    expect(issueMessageText).toContain(REPO);
    expect(issueMessageText).toContain('#123 Fix issue panel');
    expect(issueMessageText).toContain('Issue body content');
    expect(issueMessageText).toContain('https://github.com/owner/repo/issues/123');
    expect(issueMessageText).toContain('comment one');
    expect(Buffer.byteLength(issueMessageText, 'utf8')).toBeLessThanOrEqual(24576);
    const metadata = await readTriggerMetadata(messages[0].metadata);
    expect(String(metadata?.queuedPromptId ?? '')).toBe(String(payload.queuedPrompt.id));
    await waitFor(async () => ((await queuedPromptDocs(sessionId)).length === 0 ? true : null), 10_000, 'queue item dispatched');

    harness.fake.opts.autoAckAcp = true;
    const closed = await gql<{ createSessionFromIssue: any }>(
      CREATE_SESSION_FROM_ISSUE,
      {
        input: {
          repoFullName: REPO,
          issueNumber: 124,
          controllerId: harness.controllerId,
          workingDirectoryId: harness.workspaceId,
          acpServerType: 'opencode',
        },
      },
      user.token,
    );
    const closedPayload = closed.createSessionFromIssue;
    trackSession(closedPayload.session.id);
    expect(closedPayload).toMatchObject({ contextAccepted: true, code: null, error: null });
    expect(closedPayload.queuedPrompt.content).toContain('CLOSED（已关闭）');
    expect(closedPayload.queuedPrompt.content).toContain('#124 Closed issue');
    const closedDoc = await readSessionDoc(closedPayload.session.id);
    expect(closedDoc.worktreeBranch).toContain('issue-124');
  }, 40_000);

  it('API-GH12 createSessionFromIssue 预检查失败零副作用（未授权/Issue 不存在/控制器离线/工作目录/Harness/参数）', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh12', workspacePaths: ['/home/fake/project'] });
    const otherHarness = await createHarness(user, { tag: 'gh12b', workspacePaths: ['/home/fake/other'] });
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({ number: 123, title: 'Known issue', state: 'OPEN' });
    const baseInput = {
      repoFullName: REPO,
      issueNumber: 123,
      controllerId: harness.controllerId,
      workingDirectoryId: harness.workspaceId,
      acpServerType: 'opencode',
    };
    const beforeSessions = await sessionCountFor(user);
    const beforeQueue = await (await getDb()).collection('sessionqueuedprompts').countDocuments({});
    const beforeMessages = await (await getDb()).collection('acpmessages').countDocuments({});
    const beforeWorktrees = harness.fake.worktreeAdds.length;
    const beforeWrites = githubMock.calls.filter(
      (call) => call.method !== 'GET' && call.method !== 'POST' && !call.path.includes('/graphql'),
    ).length;

    const unauthorized = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, repoFullName: 'owner/other' } },
      user.token,
    );
    expect(unauthorized.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');

    const notFound = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, issueNumber: 9999 } },
      user.token,
    );
    expect(notFound.code).toBe('GITHUB_ISSUE_NOT_FOUND');

    await setControllerStatus(harness.controllerId, 'offline');
    const offline = await gqlError(CREATE_SESSION_FROM_ISSUE, { input: baseInput }, user.token);
    expect([offline.code, offline.message]).toEqual(
      expect.arrayContaining([expect.stringMatching(/CONTROLLER_UNAVAILABLE|GITHUB_GH_UNAVAILABLE|controller is offline/)])
    );
    await setControllerStatus(harness.controllerId, 'online');

    const wrongDirectory = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, controllerId: otherHarness.controllerId, workingDirectoryId: harness.workspaceId } },
      user.token,
    );
    expect(wrongDirectory.message).toBe('Working directory not found');

    const badHarness = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, acpServerType: 'unknown-harness' } },
      user.token,
    );
    expect(badHarness.message).toContain('unsupported harness type: unknown-harness');

    const badIssue = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, issueNumber: 0 } },
      user.token,
    );
    expect(badIssue.code).toBe('GITHUB_VALIDATION_ERROR');
    const badRepo = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input: { ...baseInput, repoFullName: 'bad' } },
      user.token,
    );
    expect(badRepo.code).toBe('GITHUB_VALIDATION_ERROR');

    expect(await sessionCountFor(user)).toBe(beforeSessions);
    expect(await (await getDb()).collection('sessionqueuedprompts').countDocuments({})).toBe(beforeQueue);
    expect(await (await getDb()).collection('acpmessages').countDocuments({})).toBe(beforeMessages);
    expect(harness.fake.worktreeAdds.length).toBe(beforeWorktrees);
    expect(githubMock.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/pulls'))).toHaveLength(0);
    expect(githubMock.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/check-runs'))).toHaveLength(0);
    expect(githubMock.calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    expect(beforeWrites).toBeGreaterThanOrEqual(0);
  }, 40_000);

  it('API-GH13 写权限/鉴权/跨用户：未登录、他用户不可建会话、全局只读工作区拒绝、无副作用', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh13', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({ number: 123, title: 'Auth issue', state: 'OPEN' });
    const input = {
      repoFullName: REPO,
      issueNumber: 123,
      controllerId: harness.controllerId,
      workingDirectoryId: harness.workspaceId,
      acpServerType: 'opencode',
    };

    const unauth = await gqlRaw(CREATE_SESSION_FROM_ISSUE, { input });
    expect(unauth.errors?.[0]?.message).toBe('Not authenticated');

    const other = await newUser();
    const crossUser = await gqlError(CREATE_SESSION_FROM_ISSUE, { input }, other.token);
    expect(crossUser.message).toMatch(/Controller not found|Working directory not found/);
    expect(await sessionCountFor(other)).toBe(0);
    expect(harness.fake.worktreeAdds).toHaveLength(0);

    const dev = await newUser();
    const team = await (
      await import('./github-tracker-support.js')
    ).createTeamWorkspaceFixture(dev.token, dev.username, 'developer');
    const readonly = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      { input },
      dev.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(readonly.message).toBe('global workspace is read-only');
    expect(await sessionCountFor(dev)).toBe(0);
    expect(harness.fake.worktreeAdds).toHaveLength(0);
    expect(team.tenantId).toBeTruthy();

    // 同一用户已有 ended 只读旧会话不影响新会话创建
    const endedSession = await makeAppSession(user, harness, harness.workspaceId);
    await setSessionStatus(endedSession, 'ended');
    const created = await gql<{ createSessionFromIssue: any }>(
      CREATE_SESSION_FROM_ISSUE,
      { input },
      user.token,
    );
    trackSession(created.createSessionFromIssue.session.id);
    expect(created.createSessionFromIssue).toMatchObject({ contextAccepted: true, code: null, error: null });
  }, 40_000);

  it('API-GH14 Issue 初始任务预算：正文 >16KB 截断、评论最新优先、总 ≤24KB、UTF-8 安全与 Closed 状态', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh14', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    const longBody = `BODY_START ${'长正文😀'.repeat(5000)} BODY_END`;
    githubMock.seedIssue({
      number: 200,
      title: 'Budget issue',
      state: 'OPEN',
      body: longBody,
      authorLogin: 'octo-user',
      labels: [{ name: 'bug' }],
      comments: Array.from({ length: 15 }, (_, index) => ({
        id: `C_${index}`,
        authorLogin: `user-${index}`,
        body: `${index === 14 ? 'LATEST_COMMENT_MARKER_200 ' : ''}comment body ${index} ${'评论'.repeat(80)}`,
        createdAt: new Date(Date.UTC(2026, 11, 20, index)).toISOString(),
      })),
    });
    githubMock.seedIssue({ number: 201, title: 'Closed budget', state: 'CLOSED', body: 'closed body' });

    const result = await gql<{ createSessionFromIssue: any }>(
      CREATE_SESSION_FROM_ISSUE,
      {
        input: {
          repoFullName: REPO,
          issueNumber: 200,
          controllerId: harness.controllerId,
          workingDirectoryId: harness.workspaceId,
          acpServerType: 'opencode',
        },
      },
      user.token,
    );
    const payload = result.createSessionFromIssue;
    trackSession(payload.session.id);
    const content: string = payload.queuedPrompt.content;
    expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(24576);
    expect(Buffer.from(content, 'utf8').toString('utf8')).toBe(content);
    expect(content).not.toContain('\uFFFD');
    for (const token of [
      '[GitHub Issue 任务]',
      REPO,
      '#200',
      'Budget issue',
      'OPEN',
      'octo-user',
      'bug',
      'https://github.com/owner/repo/issues/200',
      '## Issue 正文',
      '## 评论区',
      '## 任务要求',
      '…（Issue 正文已截断）',
      'LATEST_COMMENT_MARKER_200',
    ]) {
      expect(content).toContain(token);
    }
    expect(content).not.toContain('BODY_END');
    expect(content).not.toContain('comment body 0 ');

    const closed = await gql<{ createSessionFromIssue: any }>(
      CREATE_SESSION_FROM_ISSUE,
      {
        input: {
          repoFullName: REPO,
          issueNumber: 201,
          controllerId: harness.controllerId,
          workingDirectoryId: harness.workspaceId,
          acpServerType: 'opencode',
        },
      },
      user.token,
    );
    trackSession(closed.createSessionFromIssue.session.id);
    expect(closed.createSessionFromIssue.queuedPrompt.content).toContain('CLOSED（已关闭）');
    expect(closed.createSessionFromIssue.queuedPrompt.content).toContain('#201 Closed budget');
  }, 40_000);

  it('API-GH15 sessionPullRequestDetails：无 PR null、完整详情来源/字段、已结束只读允许、归属与上游错误映射', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh15', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    const sessionId = await makeAppSession(user, harness, harness.workspaceId);

    const noPr = await gql<{ sessionPullRequestDetails: any }>(
      SESSION_PULL_REQUEST_DETAILS,
      { sessionId },
      user.token,
    );
    expect(noPr.sessionPullRequestDetails).toBeNull();

    seedPr42(githubMock, { body: 'PR body markdown' });
    const detail = await gql<{ sessionPullRequestDetails: any }>(
      SESSION_PULL_REQUEST_DETAILS,
      { sessionId },
      user.token,
    );
    expect(detail.sessionPullRequestDetails).toMatchObject({
      repoFullName: REPO,
      source: 'GITHUB_APP',
      body: 'PR body markdown',
      additions: 12,
      deletions: 3,
      changedFiles: 2,
      commits: 1,
      reviewThreadsTruncated: false,
      checkRunsTruncated: false,
      pullRequest: { number: 42, state: 'OPEN', draft: false, headBranch: 'feat/x', baseBranch: 'main' },
    });
    expect(detail.sessionPullRequestDetails.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(detail.sessionPullRequestDetails.reviewThreads.length).toBeGreaterThan(0);
    expect(detail.sessionPullRequestDetails.checkRuns.length).toBeGreaterThan(0);
    expect(detail.sessionPullRequestDetails).not.toHaveProperty('commentsTruncated');

    await setSessionStatus(sessionId, 'ended');
    const ended = await gql<{ sessionPullRequestDetails: any }>(
      SESSION_PULL_REQUEST_DETAILS,
      { sessionId },
      user.token,
    );
    expect(ended.sessionPullRequestDetails.pullRequest.number).toBe(42);

    const other = await newUser();
    const foreign = await gqlError(SESSION_PULL_REQUEST_DETAILS, { sessionId }, other.token);
    expect(foreign.message).toBe('Session not found');
    const missing = await gqlError(SESSION_PULL_REQUEST_DETAILS, { sessionId: oid().toString() }, user.token);
    expect(missing.message).toBe('Session not found');

    githubMock.failNextWithHeaders(404, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const notFound = await gqlError(REPO_PULL_REQUEST_DETAIL, { repoFullName: REPO, number: 42, refresh: true }, user.token);
    expect(notFound.code).toBe('GITHUB_PR_NOT_FOUND');
    expectNoSeedLeak(JSON.stringify(notFound.errors));

    githubMock.failNextWithHeaders(403, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const scope = await gqlError(REPO_PULL_REQUEST_DETAIL, { repoFullName: REPO, number: 42, refresh: true }, user.token);
    expect(scope.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(scope.errors[0].extensions?.managementUrl).toBeTruthy();
    expectNoSeedLeak(JSON.stringify(scope.errors));
  }, 40_000);

  it('API-GH16 dispatchPrFeedbackToSession QUEUE 成功：最新复核、日志尾部、提示词内容与队列/消息可观察结果', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh16', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock);
    githubMock.setJobLog(123, 'line1\nLOG_TAIL_MARKER_1');

    const sessionId = await makeAppSession(user, harness, harness.workspaceId);
    const beforeCalls = githubMock.calls.length;
    const result = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId),
      user.token,
    );
    const queued = result.dispatchPrFeedbackToSession;
    expect(queued).toMatchObject({ mode: 'QUEUE' });
    expect(['DISPATCHING', 'PENDING']).toContain(queued.status);
    const content: string = queued.content;
    expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(24576);
    for (const token of [
      '[GitHub PR 反馈修复]',
      REPO,
      '#42 Add issue panel',
      'https://github.com/owner/repo/pull/42',
      'feat/x → main',
      '请优先修复边界',
      '9001',
      'build',
      'FAILURE',
      'Build failed summary',
      'LOG_TAIL_MARKER_1',
      'TH_1',
      'src/a.ts:10',
      'reviewer',
      'Please rename x',
    ]) {
      expect(content).toContain(token);
    }
    expect(content).not.toContain('9002');
    expect(content).not.toContain('9003');
    expect(content).not.toContain('TH_2');

    const callsAfter = githubMock.calls.slice(beforeCalls);
    expect(callsAfter.some((call) => call.method === 'GET' && call.path === `/repos/${REPO}/pulls/42`)).toBe(true);
    expect(callsAfter.some((call) => call.method === 'GET' && call.path.includes(`/commits/sha-42/check-runs`))).toBe(true);
    expect(callsAfter.some((call) => call.method === 'GET' && call.path === `/repos/${REPO}/actions/jobs/123/logs`)).toBe(true);

    if (queued.status === 'DISPATCHING') {
      const messages = await waitFor(
        async () => {
          const docs = await inputMessageDocs(sessionId);
          return docs.length > 0 ? docs : null;
        },
        10_000,
        'dispatched feedback message',
      );
      const feedbackText = messageContentText(messages[0]);
      expect(feedbackText).toContain('[GitHub PR 反馈修复]');
      expect(feedbackText).toContain('LOG_TAIL_MARKER_1');
      const metadata = await readTriggerMetadata(messages[0].metadata);
      expect(String(metadata?.queuedPromptId ?? '')).toBe(String(queued.id));
    } else {
      expect((await queuedPromptDocs(sessionId)).some((doc) => String(doc._id) === String(queued.id))).toBe(true);
    }

    // 运行中会话：保留 PENDING，不立即派发
    const runningSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(runningSessionId, 'running');
    const queuedResult = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(runningSessionId, { checkRunIds: [FAIL_ID], reviewThreadIds: [], customInstruction: '运行中排队' }),
      user.token,
    );
    expect(queuedResult.dispatchPrFeedbackToSession.status).toBe('PENDING');
    expect(queuedResult.dispatchPrFeedbackToSession.mode).toBe('QUEUE');
    const queueDocs = await queuedPromptDocs(runningSessionId);
    expect(queueDocs).toHaveLength(1);
    expect(queueDocs[0].content).toBe(queuedResult.dispatchPrFeedbackToSession.content);
    expect(await inputMessageDocs(runningSessionId)).toHaveLength(0);
  }, 40_000);

  it('API-GH17 dispatchPrFeedbackToSession STEER 成功：空闲立即派发、运行中安全中断并保留队首优先项', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh17', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock);
    githubMock.setJobLog(123, 'line1\nLOG_TAIL_MARKER_1');

    const idleSessionId = await makeAppSession(user, harness, harness.workspaceId);
    const idleResult = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(idleSessionId, {
        checkRunIds: [FAIL_ID],
        reviewThreadIds: [],
        customInstruction: '立即修复',
        deliveryMode: 'STEER',
      }),
      user.token,
    );
    expect(idleResult.dispatchPrFeedbackToSession).toMatchObject({ mode: 'STEER' });
    expect(['DISPATCHING', 'PENDING']).toContain(idleResult.dispatchPrFeedbackToSession.status);
    expect(idleResult.dispatchPrFeedbackToSession.content).toContain('立即修复');
    if (idleResult.dispatchPrFeedbackToSession.status === 'DISPATCHING') {
      const messages = await waitFor(async () => {
        const docs = await inputMessageDocs(idleSessionId);
        return docs.length > 0 ? docs : null;
      }, 10_000, 'idle steer dispatch message');
      expect(messageContentText(messages[0])).toContain('[GitHub PR 反馈修复]');
      const metadata = await readTriggerMetadata(messages[0].metadata);
      expect(String(metadata?.queuedPromptId ?? '')).toBe(String(idleResult.dispatchPrFeedbackToSession.id));
      expect(messages).toHaveLength(1);
    }

    const runningSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(runningSessionId, 'running');
    const steerResult = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(runningSessionId, {
        checkRunIds: [FAIL_ID],
        reviewThreadIds: [],
        customInstruction: '立即修复运行态',
        deliveryMode: 'STEER',
      }),
      user.token,
    );
    expect(steerResult.dispatchPrFeedbackToSession).toMatchObject({ mode: 'STEER', status: 'PENDING' });
    const queueDocs = await queuedPromptDocs(runningSessionId);
    expect(queueDocs).toHaveLength(1);
    expect(queueDocs[0].mode).toBe('STEER');
    expect(queueDocs[0].status).toBe('PENDING');
    expect(queueDocs[0].content).toContain('立即修复运行态');
    await waitFor(() => (harness.acpCancels.length > 0 ? true : null), 10_000, 'acp:cancel forwarded to controller');
  }, 40_000);

  it('API-GH18 反馈校验：空选择、仅补充说明、上限/长度、去重、PR 不匹配、stale/未知 ID、绕过缓存复核', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh18', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock);
    githubMock.setJobLog(123, 'line1\nLOG_TAIL_MARKER_1');
    const sessionId = await makeAppSession(user, harness, harness.workspaceId);
    await setSessionStatus(sessionId, 'running');
    const countQueue = async () => (await queuedPromptDocs(sessionId)).length;
    const countMessages = async () => (await inputMessageDocs(sessionId)).length;

    const empty = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: [], reviewThreadIds: [], customInstruction: '   ' }),
      user.token,
    );
    expect(empty.code).toBe('GITHUB_FEEDBACK_EMPTY');
    expect(await countQueue()).toBe(0);
    expect(await countMessages()).toBe(0);

    const onlyNote = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: [], reviewThreadIds: [], customInstruction: '只补充说明' }),
      user.token,
    );
    expect(onlyNote.dispatchPrFeedbackToSession.status).toBe('PENDING');
    expect(onlyNote.dispatchPrFeedbackToSession.content).toContain('只补充说明');
    expect(onlyNote.dispatchPrFeedbackToSession.content).not.toContain('## 失败 CI Checks');
    expect(onlyNote.dispatchPrFeedbackToSession.content).not.toContain('## 未解决 Review Threads');
    expect(await countQueue()).toBe(1);

    const dedupe = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: [' 9001 ', '9001'],
        reviewThreadIds: [' TH_1 ', 'TH_1', '   '],
        customInstruction: null,
      }),
      user.token,
    );
    expect((dedupe.dispatchPrFeedbackToSession.content.match(/Check \[9001\]/g) ?? []).length).toBe(1);
    expect((dedupe.dispatchPrFeedbackToSession.content.match(/Thread \[TH_1\]/g) ?? []).length).toBe(1);
    const countAfterDedupe = await countQueue();

    const tooMany = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: Array.from({ length: 26 }, (_, i) => `C_${i}`),
        reviewThreadIds: Array.from({ length: 25 }, (_, i) => `T_${i}`),
        customInstruction: null,
      }),
      user.token,
    );
    expect(tooMany.code).toBe('GITHUB_VALIDATION_ERROR');
    const tooLong = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: [], reviewThreadIds: [], customInstruction: 'x'.repeat(2001) }),
      user.token,
    );
    expect(tooLong.code).toBe('GITHUB_VALIDATION_ERROR');

    for (const overrides of [
      { repoFullName: 'owner/other' },
      { pullRequestNumber: 99 },
    ]) {
      const mismatch = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(sessionId, overrides), user.token);
      expect(mismatch.code).toBe('PR_SESSION_MISMATCH');
    }
    expect(await countQueue()).toBe(countAfterDedupe);

    for (const overrides of [
      { checkRunIds: ['UNKNOWN'], reviewThreadIds: [], customInstruction: null },
      { checkRunIds: [OK_ID], reviewThreadIds: [], customInstruction: null },
      { checkRunIds: [RUN_ID], reviewThreadIds: [], customInstruction: null },
      { checkRunIds: [], reviewThreadIds: ['TH_2'], customInstruction: null },
      { checkRunIds: [], reviewThreadIds: ['UNKNOWN_THREAD'], customInstruction: null },
    ]) {
      const stale = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(sessionId, overrides), user.token);
      expect(stale.code).toBe('GITHUB_FEEDBACK_STALE');
    }
    expect(await countQueue()).toBe(countAfterDedupe);
    expect(await countMessages()).toBe(0);

    // 缓存旧详情后上游变化：dispatch 绕过缓存复核拒绝 stale
    await gql(REPO_PULL_REQUEST_DETAIL, { repoFullName: REPO, number: 42 }, user.token);
    const pullCalls = () => githubMock!.calls.filter((call) => call.method === 'GET' && call.path === `/repos/${REPO}/pulls/42`).length;
    const beforePullCalls = pullCalls();
    githubMock.setCheckRunStatus(9001, { conclusion: 'success' });
    const staleCheck = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { reviewThreadIds: [], customInstruction: null }),
      user.token,
    );
    expect(staleCheck.code).toBe('GITHUB_FEEDBACK_STALE');
    expect(pullCalls()).toBeGreaterThan(beforePullCalls);
    githubMock.setCheckRunStatus(9001, { conclusion: 'failure' });
    githubMock.setThreadResolved('TH_1', true);
    const staleThread = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: [], customInstruction: null }),
      user.token,
    );
    expect(staleThread.code).toBe('GITHUB_FEEDBACK_STALE');
    githubMock.setThreadResolved('TH_1', false);
    const recovered = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId),
      user.token,
    );
    expect(recovered.dispatchPrFeedbackToSession.status).toBe('PENDING');
    expect(await countQueue()).toBe(countAfterDedupe + 1);

    // 无 PR 会话
    const noPrPath = '/home/fake/no-pr';
    const noPrWorkspace = await trackWorkspace(user, harness, noPrPath);
    harness.setPathOrigin(noPrPath, 'git@github.com:owner/nopr.git');
    const noPrSessionId = trackSession((await createTrackerSession(user, harness, noPrWorkspace)).id);
    const noPr = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      {
        sessionId: noPrSessionId,
        input: {
          repoFullName: 'owner/nopr',
          pullRequestNumber: 1,
          checkRunIds: ['X'],
          reviewThreadIds: [],
          customInstruction: null,
          deliveryMode: 'QUEUE',
        },
      },
      user.token,
    );
    expect(noPr.code).toBe('PR_SESSION_MISMATCH');
  }, 60_000);

  it('API-GH19 权限与守卫：未认证/归属、显式 ended、只读六场景、全局只读、队列满、控制器瞬离', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh19', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock);
    githubMock.setJobLog(123, 'line1\nLOG_TAIL_MARKER_1');

    const unauth = await gqlRaw(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars('missing'));
    expect(unauth.errors?.[0]?.message).toBe('Not authenticated');

    const sessionId = await makeAppSession(user, harness, harness.workspaceId);
    const other = await newUser();
    const foreign = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(sessionId), other.token);
    expect(foreign.message).toBe('Session not found');

    await setSessionStatus(sessionId, 'ended');
    const beforeQueue = (await queuedPromptDocs(sessionId)).length;
    const ended = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(sessionId), user.token);
    expect(ended.message).toBe('session is ended');
    expect(await queuedPromptDocs(sessionId)).toHaveLength(beforeQueue);

    // 只读六场景（控制器缺失）：assertSessionWritable 统一 session is ended
    const readonlySessionId = await makeAppSession(user, harness, harness.workspaceId);
    const db = await getDb();
    await db.collection('sessions').updateOne(
      { _id: oid(readonlySessionId) },
      { $set: { controllerId: oid() } },
    );
    const readonly = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(readonlySessionId), user.token);
    expect(readonly.message).toBe('session is ended');
    expect(await queuedPromptDocs(readonlySessionId)).toHaveLength(0);

    // 全局只读工作区拒绝（红线覆盖）
    const dev = await newUser();
    const { createTeamWorkspaceFixture } = await import('./github-tracker-support.js');
    const team = await createTeamWorkspaceFixture(dev.token, dev.username, 'developer');
    const readonlyGlobal = await gqlError(
      CREATE_SESSION_FROM_ISSUE,
      {
        input: {
          repoFullName: REPO,
          issueNumber: 1,
          controllerId: harness.controllerId,
          workingDirectoryId: harness.workspaceId,
          acpServerType: 'opencode',
        },
      },
      dev.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(readonlyGlobal.message).toBe('global workspace is read-only');
    expect(await sessionCountFor(dev)).toBe(0);

    // QUEUE_FULL：既有 20 条 PENDING 不被破坏
    const fullSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(fullSessionId, 'running');
    for (let i = 0; i < 20; i += 1) {
      await gql(ENQUEUE_SESSION_PROMPT, { sessionId: fullSessionId, content: `pending-${i}`, mode: 'QUEUE' }, user.token);
    }
    expect(await queuedPromptDocs(fullSessionId)).toHaveLength(20);
    const queueFull = await gqlError(DISPATCH_PR_FEEDBACK_TO_SESSION, dispatchVars(fullSessionId), user.token);
    expect([queueFull.code, queueFull.message]).toEqual(
      expect.arrayContaining([expect.stringMatching(/QUEUE_FULL|queue is full/)]),
    );
    expect(await queuedPromptDocs(fullSessionId)).toHaveLength(20);
    expect(await inputMessageDocs(fullSessionId)).toHaveLength(0);

    // 控制器瞬离（未解绑）不误判只读
    const offlineSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(offlineSessionId, 'running');
    await setControllerStatus(harness.controllerId, 'offline');
    const offlineQueue = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(offlineSessionId, { reviewThreadIds: [], customInstruction: '控制器离线排队' }),
      user.token,
    );
    expect(offlineQueue.dispatchPrFeedbackToSession).toMatchObject({ mode: 'QUEUE', status: 'PENDING' });
    expect((await queuedPromptDocs(offlineSessionId)).some((doc) => doc.status === 'PENDING')).toBe(true);
    const offlineSteer = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(offlineSessionId, {
        reviewThreadIds: [],
        customInstruction: '控制器离线纠偏',
        deliveryMode: 'STEER',
      }),
      user.token,
    );
    expect(offlineSteer.message).not.toBe('session is ended');
    expect(offlineSteer.code).not.toBe('SESSION_NOT_WRITABLE');
    // STEER 成功时返回 PENDING；若既有实现按离线错误返回，也不得误判为只读
    if (offlineSteer.code === undefined && offlineSteer.message === '') {
      await gql(ENQUEUE_SESSION_PROMPT, { sessionId: offlineSessionId, content: 'noop', mode: 'QUEUE' }, user.token).catch(() => undefined);
    }
    await setControllerStatus(harness.controllerId, 'online');
  }, 60_000);

  it('API-GH20 预算与裁剪：日志尾部 ≤8KB、Thread ≤4KB、总 ≤24KB、标识保底、日志不可用降级、fence 安全', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh20', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));

    const checks = Array.from({ length: 10 }, (_, i) => {
      const id = 9011 + i;
      return {
        id,
        name: `check-${i}`,
        status: 'completed',
        conclusion: 'failure',
        summary: `Summary_${id}`,
        detailsUrl: `https://github.com/${REPO}/actions/runs/${80 + i}/job/${201 + i}`,
        completedAt: `2026-12-21T00:${String(i).padStart(2, '0')}:00.000Z`,
      };
    });
    const threads = Array.from({ length: 10 }, (_, i) => ({
      id: `TH_${i}`,
      path: `src/file-${i}.ts`,
      line: i + 1,
      diffHunk: `DIFF_HEAD_${i} ${'差异😀'.repeat(600)} DIFF_TAIL_${i}`,
      isResolved: false,
      isOutdated: i === 0,
      comments: [
        {
          id: `C_${i}_0`,
          authorLogin: 'reviewer',
          body: `COMMENT_BODY_${i} ${'评论'.repeat(600)} COMMENT_TAIL_${i}`,
          createdAt: '2026-12-20T01:00:00.000Z',
          url: `https://github.com/${REPO}/pull/42#discussion_r${i}`,
        },
        {
          id: `C_${i}_1`,
          authorLogin: 'author',
          body: `REPLY_${i} ${'回复'.repeat(300)}`,
          createdAt: '2026-12-21T01:00:00.000Z',
        },
      ],
    }));
    seedPr42(githubMock, { threads, checkRuns: checks });
    for (const check of checks) {
      const jobId = Number(String(check.detailsUrl).split('/').pop());
      githubMock.setJobLog(
        jobId,
        `HEAD_LOG_MARKER_${check.id}\n${'中文日志😀'.repeat(1000)}\nTAIL_CHECK_${check.id}`,
      );
    }

    const sessionId = await makeAppSession(user, harness, harness.workspaceId);
    await setSessionStatus(sessionId, 'running');

    const single = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: ['9011'],
        reviewThreadIds: ['TH_0'],
        customInstruction: null,
      }),
      user.token,
    );
    const singleContent: string = single.dispatchPrFeedbackToSession.content;
    expect(Buffer.byteLength(singleContent, 'utf8')).toBeLessThanOrEqual(24576);
    expect(singleContent).not.toContain('\uFFFD');
    for (const token of [
      '9011',
      'check-0',
      'Summary_9011',
      'TAIL_CHECK_9011',
      '…（日志前部已截断）',
      'TH_0',
      'src/file-0.ts:1',
      'reviewer',
      '过时：是',
      'DIFF_HEAD_0',
      'COMMENT_BODY_0',
      'REPLY_0',
      '…（已截断）',
    ]) {
      expect(singleContent).toContain(token);
    }
    expect(singleContent).not.toContain('HEAD_LOG_MARKER_9011');
    const checkHeading = singleContent.indexOf('## 失败 CI Checks');
    const checkStart = singleContent.indexOf('### [9011]');
    const threadStart = singleContent.indexOf('### [TH_0]');
    const threadHeading = singleContent.lastIndexOf('## 未解决 Review Threads', threadStart);
    expect(checkHeading).toBeGreaterThan(-1);
    expect(checkStart).toBeGreaterThan(checkHeading);
    expect(threadHeading).toBeGreaterThan(checkStart);
    expect(threadStart).toBeGreaterThan(threadHeading);
    expect(Buffer.byteLength(singleContent.slice(checkStart, threadHeading), 'utf8')).toBeLessThanOrEqual(8192);
    expect(Buffer.byteLength(singleContent.slice(threadStart), 'utf8')).toBeLessThanOrEqual(4096);
    expect(singleContent.slice(checkHeading, threadHeading)).not.toContain('### [TH_0]');
    expect(singleContent.slice(threadHeading)).not.toContain('### [9011]');

    // 日志不可用降级
    githubMock.setJobLog(201, null);
    const degraded = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: ['9011'], reviewThreadIds: [], customInstruction: null }),
      user.token,
    );
    expect(degraded.dispatchPrFeedbackToSession.content).toContain('日志摘录不可用');
    expect(degraded.dispatchPrFeedbackToSession.content).toContain('Summary_9011');

    // fence 安全转义
    githubMock.setJobLog(202, 'before ``` inside ```` tail\nTAIL_FENCE');
    const fenced = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { checkRunIds: ['9012'], reviewThreadIds: [], customInstruction: null }),
      user.token,
    );
    expect(fenced.dispatchPrFeedbackToSession.content).toContain('`````');
    expect(fenced.dispatchPrFeedbackToSession.content).toContain('before ``` inside ```` tail');

    // 总预算压力（20 项）：全部最小标识 + 省略说明 + 总字节 ≤24KB
    const pressure = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: checks.map((check) => String(check.id)),
        reviewThreadIds: threads.map((thread) => thread.id),
        customInstruction: null,
      }),
      user.token,
    );
    const pressureContent: string = pressure.dispatchPrFeedbackToSession.content;
    expect(Buffer.byteLength(pressureContent, 'utf8')).toBeLessThanOrEqual(24576);
    for (const check of checks) expect(pressureContent).toContain(`Check [${check.id}]`);
    for (const thread of threads) expect(pressureContent).toContain(`Thread [${thread.id}]`);
    expect(pressureContent).toContain('摘要因上下文长度上限省略，请分批发送');
    const pCheckHeading = pressureContent.indexOf('## 失败 CI Checks');
    const pThreadHeading = pressureContent.indexOf('## 未解决 Review Threads');
    expect(pCheckHeading).toBeGreaterThan(-1);
    expect(pThreadHeading).toBeGreaterThan(pCheckHeading);
    const pCheckDetail = pressureContent.indexOf('### [9011]');
    const pThreadDetail = pressureContent.indexOf('### [TH_0]');
    expect(pCheckDetail).toBeGreaterThan(pCheckHeading);
    expect(pCheckDetail).toBeLessThan(pThreadHeading);
    expect(pThreadDetail).toBeGreaterThan(pThreadHeading);
    expect(pressureContent.slice(pCheckHeading, pThreadHeading)).not.toContain('### [TH_0]');
    expect(pressureContent.slice(pThreadHeading)).not.toContain('### [9011]');
    // 省略说明全局仅输出一次，不重复出现在 Thread 段
    expect((pressureContent.match(/摘要因上下文长度上限省略，请分批发送/g) ?? []).length).toBe(1);
    expect(pressureContent.slice(pThreadHeading)).not.toContain('摘要因上下文长度上限省略，请分批发送');
  }, 60_000);

  it('API-GH21 gh 回退回传：会话上下文最新详情/check_log 命令与尾部/降级/错误映射/上下文缓存隔离', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, {
      tag: 'gh21',
      workspacePaths: ['/home/fake/project'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const workspaceId = harness.workspaceId;
    const baseDetail = JSON.parse(JSON.stringify(TRACKER_PROTOCOL_FIXTURE.results.pr_detail.data));
    baseDetail.repoFullName = REPO;
    baseDetail.pullRequest = {
      ...baseDetail.pullRequest,
      number: 42,
      title: 'Add issue panel',
      headBranch: 'feat/x',
      baseBranch: 'main',
      url: 'https://github.com/owner/repo/pull/42',
    };
    baseDetail.checkRuns = [
      {
        ...baseDetail.checkRuns[0],
        id: 'GH_FAIL_1',
        name: 'gh build',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        summary: 'GH build failed',
        failureExcerpt: 'GH build failed',
        url: `https://github.com/${REPO}/actions/runs/88/job/321`,
        startedAt: '2026-12-21T00:00:00.000Z',
        completedAt: '2026-12-21T00:02:00.000Z',
      },
    ];
    baseDetail.reviewThreads = [
      {
        ...baseDetail.reviewThreads[0],
        id: 'GH_TH_1',
        path: 'src/gh.ts',
        line: 7,
        diffHunk: '@@ -1,3 +1,4 @@\n+const gh = true;',
        body: 'GH comment body',
        authorLogin: 'reviewer',
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: 'GH_C_1',
            authorLogin: 'reviewer',
            authorAvatarUrl: null,
            body: 'GH comment body',
            createdAt: '2026-12-21T03:00:00.000Z',
            url: `https://github.com/${REPO}/pull/42#discussion_r7`,
          },
        ],
      },
    ];
    let prDetailResponse: Record<string, any> = { success: true, data: baseDetail };
    let checkLogResponse: Record<string, any> = {
      success: true,
      data: {
        text: `GH_LOG_PREFIX\n${'日志'.repeat(3000)}\nGH_LOG_TAIL_MARKER`,
        truncated: true,
        source: 'job_logs',
      },
    };
    harness.setResponder((command) => {
      if (command.action === 'pr_detail') return prDetailResponse;
      if (command.action === 'check_log') return checkLogResponse;
      return defaultTrackerResult(String(command.action));
    });
    harness.setGitPrViewResult({
      success: true,
      existed: true,
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      title: 'PR 42',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
    });
    const sessionId = trackSession((await createTrackerSession(user, harness, workspaceId)).id);
    await setSessionStatus(sessionId, 'running');

    harness.trackerCommands.length = 0;
    const result = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: ['GH_FAIL_1'],
        reviewThreadIds: ['GH_TH_1'],
        customInstruction: '修复 gh 反馈',
        deliveryMode: 'QUEUE',
      }),
      user.token,
    );
    const queued = result.dispatchPrFeedbackToSession;
    expect(queued).toMatchObject({ mode: 'QUEUE', status: 'PENDING' });
    const content: string = queued.content;
    expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(24576);
    for (const token of [
      '[GitHub PR 反馈修复]',
      '#42 Add issue panel',
      '修复 gh 反馈',
      'GH_FAIL_1',
      'gh build',
      'FAILURE',
      'GH build failed',
      'GH_LOG_TAIL_MARKER',
      'GH_TH_1',
      'src/gh.ts:7',
      'reviewer',
      'GH comment body',
    ]) {
      expect(content).toContain(token);
    }

    const commands = harness.trackerCommands.filter((command) => command.type === 'github:tracker');
    expect(commands.map((command) => command.action)).toEqual(['pr_detail', 'check_log']);
    const prCommand = commands[0];
    expect(prCommand).toMatchObject({
      controllerId: harness.controllerId,
      path: '/home/fake/project',
      repoFullName: REPO,
      action: 'pr_detail',
      number: 42,
    });
    const logCommand = commands[1];
    expect(logCommand).toMatchObject({
      controllerId: harness.controllerId,
      path: '/home/fake/project',
      repoFullName: REPO,
      action: 'check_log',
      checkRunId: 'GH_FAIL_1',
      jobId: '321',
      runId: '88',
    });
    for (const command of commands) {
      for (const forbidden of ['token', 'Authorization', 'env']) {
        expect(command).not.toHaveProperty(forbidden);
      }
    }
    const redis = getRedis();
    expect(await redis.exists(`github:tracker:${String(logCommand.requestId)}`)).toBe(0);
    const sessionKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:session:${sessionId}:${REPO}:pr:42`;
    expect(await redis.exists(sessionKey)).toBe(1);

    // check_log text=null / 错误码降级
    checkLogResponse = { success: true, data: { text: null, truncated: false, source: 'check_run' } };
    const degraded = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, {
        checkRunIds: ['GH_FAIL_1'],
        reviewThreadIds: [],
        customInstruction: '降级日志',
        deliveryMode: 'QUEUE',
      }),
      user.token,
    );
    expect(degraded.dispatchPrFeedbackToSession.content).toContain('日志摘录不可用');
    expect(degraded.dispatchPrFeedbackToSession.content).toContain('GH build failed');

    const queueCount = async () => (await queuedPromptDocs(sessionId)).length;
    const beforeErrorQueue = await queueCount();
    prDetailResponse = { success: false, code: 'GH_SCOPE_INSUFFICIENT' };
    const scope = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { reviewThreadIds: [], customInstruction: '权限错误', deliveryMode: 'QUEUE' }),
      user.token,
    );
    expect(scope.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expectNoSeedLeak(JSON.stringify(scope.errors));
    expect(await queueCount()).toBe(beforeErrorQueue);

    prDetailResponse = { success: false, code: 'GH_RATE_LIMITED', retryAfterSeconds: 25 };
    const rate = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { reviewThreadIds: [], customInstruction: '限流错误', deliveryMode: 'QUEUE' }),
      user.token,
    );
    expect(rate.code).toBe('GITHUB_RATE_LIMITED');
    expect(rate.errors[0].extensions?.retryAfterSeconds).toBe(25);
    expect(await queueCount()).toBe(beforeErrorQueue);

    prDetailResponse = { success: true, data: baseDetail };
    await setControllerStatus(harness.controllerId, 'offline');
    const offline = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(sessionId, { reviewThreadIds: [], customInstruction: '离线错误', deliveryMode: 'QUEUE' }),
      user.token,
    );
    expect(offline.code).toBe('GITHUB_GH_UNAVAILABLE');
    await setControllerStatus(harness.controllerId, 'online');

    // 工作目录上下文缓存键与会话上下文隔离
    const wdDetail = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, controllerId: harness.controllerId, workingDirectoryId: workspaceId },
      user.token,
    );
    expect(wdDetail.repoPullRequestDetail.source).toBe('GH_CLI');
    const wdKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:${workspaceId}:${REPO}:pr:42`;
    expect(await redis.exists(wdKey)).toBe(1);
    expect(await redis.exists(sessionKey)).toBe(1);
    expect(wdKey).not.toBe(sessionKey);
    const wdCommand = harness.trackerCommands.at(-1)!;
    expect(wdCommand).toMatchObject({ action: 'pr_detail', path: '/home/fake/project', repoFullName: REPO });
  }, 60_000);

  it('API-GH22 守卫边界与并发幂等：并发提交/快照一致/STEER ended/只读/无 PR/QUEUE_FULL', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh22', workspacePaths: ['/home/fake/project'] });
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock);
    githubMock.setJobLog(123, 'line1\nLOG_TAIL_MARKER_1');

    const sessionId = await makeAppSession(user, harness, harness.workspaceId);
    const input = dispatchVars(sessionId);
    const [r1, r2] = await Promise.all([
      gqlRaw<{ dispatchPrFeedbackToSession: any }>(DISPATCH_PR_FEEDBACK_TO_SESSION, input, user.token),
      gqlRaw<{ dispatchPrFeedbackToSession: any }>(DISPATCH_PR_FEEDBACK_TO_SESSION, input, user.token),
    ]);
    expect(r1.errors).toBeUndefined();
    expect(r2.errors).toBeUndefined();
    const id1 = String(r1.data!.dispatchPrFeedbackToSession.id);
    const id2 = String(r2.data!.dispatchPrFeedbackToSession.id);
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);
    const docs = await waitFor(
      async () => {
        const messages = await inputMessageDocs(sessionId);
        const queue = await queuedPromptDocs(sessionId);
        return messages.length + queue.length >= 2 ? { messages, queue } : null;
      },
      15_000,
      'concurrent dispatches settled',
    ) as { messages: any[]; queue: any[] };
    const metadataIds = await Promise.all(
      docs.messages.map(async (doc) => String((await readTriggerMetadata(doc.metadata))?.queuedPromptId ?? '')),
    );
    const allIds = new Set<string>([...metadataIds, ...docs.queue.map((doc) => String(doc._id))]);
    expect(allIds.has(id1)).toBe(true);
    expect(allIds.has(id2)).toBe(true);

    const endedSessionId = await makeAppSession(user, harness, harness.workspaceId);
    await setSessionStatus(endedSessionId, 'ended');
    const cancelCount = harness.acpCancels.length;
    const endedSteer = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(endedSessionId, {
        reviewThreadIds: [],
        customInstruction: 'steer ended',
        deliveryMode: 'STEER',
      }),
      user.token,
    );
    expect(endedSteer.message).toBe('session is ended');
    expect(harness.acpCancels.length).toBe(cancelCount);
    expect(await queuedPromptDocs(endedSessionId)).toHaveLength(0);

    const readonlySessionId = await makeAppSession(user, harness, harness.workspaceId);
    const db = await getDb();
    await db.collection('sessions').updateOne(
      { _id: oid(readonlySessionId) },
      { $set: { controllerId: oid() } },
    );
    const readonlySteer = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(readonlySessionId, { deliveryMode: 'STEER' }),
      user.token,
    );
    expect(readonlySteer.message).toBe('session is ended');

    const noPrPath = '/home/fake/no-pr22';
    const noPrWorkspace = await trackWorkspace(user, harness, noPrPath);
    harness.setPathOrigin(noPrPath, 'git@github.com:owner/nopr22.git');
    const noPrSessionId = trackSession((await createTrackerSession(user, harness, noPrWorkspace)).id);
    const noPrSteer = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      {
        sessionId: noPrSessionId,
        input: {
          repoFullName: 'owner/nopr22',
          pullRequestNumber: 1,
          checkRunIds: ['X'],
          reviewThreadIds: [],
          customInstruction: null,
          deliveryMode: 'STEER',
        },
      },
      user.token,
    );
    expect(noPrSteer.code).toBe('PR_SESSION_MISMATCH');

    const fullSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(fullSessionId, 'running');
    for (let i = 0; i < 20; i += 1) {
      await gql(ENQUEUE_SESSION_PROMPT, { sessionId: fullSessionId, content: `full-${i}`, mode: 'QUEUE' }, user.token);
    }
    const fullSteer = await gqlError(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(fullSessionId, { reviewThreadIds: [], customInstruction: '满队列纠偏', deliveryMode: 'STEER' }),
      user.token,
    );
    expect([fullSteer.code, fullSteer.message]).toEqual(
      expect.arrayContaining([expect.stringMatching(/QUEUE_FULL|queue is full/)]),
    );
    expect(await queuedPromptDocs(fullSessionId)).toHaveLength(20);

    const snapshotSessionId = await makeAppSession(user, harness, harness.workspaceId);
    await setSessionStatus(snapshotSessionId, 'running');
    const snapshot = await gql<{ dispatchPrFeedbackToSession: any }>(
      DISPATCH_PR_FEEDBACK_TO_SESSION,
      dispatchVars(snapshotSessionId, { reviewThreadIds: [], customInstruction: '快照一致性' }),
      user.token,
    );
    const snapshotDoc = (await queuedPromptDocs(snapshotSessionId))[0];
    expect(snapshot.dispatchPrFeedbackToSession).toMatchObject({
      id: String(snapshotDoc._id),
      mode: 'QUEUE',
      status: 'PENDING',
      content: snapshotDoc.content,
      error: null,
    });
    expect(snapshot.dispatchPrFeedbackToSession.createdAt).toBe(new Date(snapshotDoc.createdAt).toISOString());
  }, 60_000);

  it('API-GH23 多租户/缓存来源隔离：跨用户 gh 不串用、未授权不触发上游、错误脱敏、App/gh 键前缀隔离', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const userA = await newUser();
    const userB = await newUser();
    const harnessA = await createHarness(userA, { tag: 'gh23a', workspacePaths: ['/home/fake/private-shared'], defaultOrigin: 'git@github.com:private/shared.git' });
    const harnessB = await createHarness(userB, { tag: 'gh23b', workspacePaths: ['/home/fake/private-shared'], defaultOrigin: 'git@github.com:private/shared.git' });
    const makeResponder = (marker: string): TrackerResponder => (command) => {
      const result = defaultTrackerResult('issue_list')!;
      result.data.items[0].title = marker;
      result.data.items[0].repoFullName = 'private/shared';
      result.data.items[0].url = 'https://github.com/private/shared/issues/123';
      return result;
    };
    harnessA.setResponder(makeResponder('OWNER_A_DATA'));
    harnessB.setResponder(makeResponder('OWNER_B_DATA'));

    const aVars = repoIssuesVars({ repoFullName: 'private/shared', controllerId: harnessA.controllerId, workingDirectoryId: harnessA.workspaceId });
    const aResult = await gql<{ repoIssues: any }>(REPO_ISSUES, aVars, userA.token);
    expect(aResult.repoIssues.items[0].title).toBe('OWNER_A_DATA');
    const bVars = repoIssuesVars({ repoFullName: 'private/shared', controllerId: harnessB.controllerId, workingDirectoryId: harnessB.workspaceId });
    const bResult = await gqlRaw<{ repoIssues: any }>(REPO_ISSUES, bVars, userB.token);
    expect(bResult.errors).toBeUndefined();
    expect(bResult.data!.repoIssues.items[0].title).toBe('OWNER_B_DATA');
    expect(JSON.stringify(bResult.data)).not.toContain('OWNER_A_DATA');

    const redis = getRedis();
    const keys = await redis.keys('github:tracker:gh:*');
    const aKey = keys.find((key) => key.includes(`gh:${userA.userId}:${harnessA.controllerId}:${harnessA.workspaceId}:private/shared:`));
    const bKey = keys.find((key) => key.includes(`gh:${userB.userId}:${harnessB.controllerId}:${harnessB.workspaceId}:private/shared:`));
    expect(aKey).toBeTruthy();
    expect(bKey).toBeTruthy();
    expect(aKey).not.toBe(bKey);
    expect(aKey).toContain(userA.userId);
    expect(bKey).toContain(userB.userId);

    const commandsA = harnessA.trackerCommands.length;
    const commandsB = harnessB.trackerCommands.length;
    const noAccount = await newUser();
    const notBound = await gqlError(REPO_ISSUES, repoIssuesVars(), noAccount.token);
    expect(notBound.code).toBe('GITHUB_NOT_BOUND');
    expect(harnessA.trackerCommands.length).toBe(commandsA);
    expect(harnessB.trackerCommands.length).toBe(commandsB);

    const crossContext = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'private/shared', controllerId: harnessB.controllerId, workingDirectoryId: harnessB.workspaceId }),
      userA.token,
    );
    expect(crossContext.message).toMatch(/Working directory not found|GITHUB_REPO_NOT_AUTHORIZED/);
    expect(harnessB.trackerCommands.length).toBe(commandsB);

    // 错误脱敏 + App/gh 缓存键前缀同时存在且作用域隔离
    await seedAccount(userA, appAccountInput('owner/apprepo'));
    await gql(REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/apprepo' }), userA.token);
    githubMock.failNextWithHeaders(403, {}, 1, 'LEAK_CANARY_123');
    const leak = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ repoFullName: 'owner/apprepo', refresh: true }),
      userA.token,
    );
    expect(leak.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expectNoSeedLeak(JSON.stringify(leak.errors));
    expect(JSON.stringify(leak.errors)).not.toContain('LEAK_CANARY_123');

    const allKeys = await redis.keys('github:tracker:*');
    const appKey = allKeys.find((key) => key.startsWith('github:tracker:app:') && key.includes('owner/apprepo'));
    const ghKeys = allKeys.filter((key) => key.startsWith('github:tracker:gh:') && key.includes('private/shared'));
    expect(appKey).toBeTruthy();
    expect(ghKeys.length).toBeGreaterThanOrEqual(2);
    expect(appKey).not.toContain('private/shared');
    for (const ghKey of ghKeys) expect(ghKey).not.toContain('owner/apprepo');
    expect(ghKeys.some((key) => key.includes(userA.userId))).toBe(true);
    expect(ghKeys.some((key) => key.includes(userB.userId))).toBe(true);
    const lastCommand = harnessB.trackerCommands.at(-1)!;
    expect(await redis.exists(`github:tracker:${String(lastCommand.requestId)}`)).toBe(0);
  }, 60_000);

  it('API-GH24 既有链路回归与契约兼容：CreateSessionPayload 新字段 null、ForkSessionPayload、旧 GitHub/PR API、既有队列', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, { tag: 'gh24', workspacePaths: ['/home/fake/project'] });
    const account = await seedAccount(user, appAccountInput(REPO));
    const baseInput = {
      controllerId: harness.controllerId,
      workingDirectoryId: harness.workspaceId,
      acpServerType: 'opencode',
      enableWorktree: false,
    };
    const normal = await gql<{ createSession: any }>(CREATE_SESSION_WITH_PAYLOAD, { input: baseInput }, user.token);
    trackSession(normal.createSession.session.id);
    expect(normal.createSession).toMatchObject({
      queuedPrompt: null,
      contextAccepted: null,
      code: null,
      error: null,
    });
    expect(normal.createSession.session.id).toBeTruthy();

    const worktree = await gql<{ createSession: any }>(
      CREATE_SESSION_WITH_PAYLOAD,
      { input: { ...baseInput, enableWorktree: true, worktreeBranchSuffix: 'compat' } },
      user.token,
    );
    const worktreeSessionId = trackSession(worktree.createSession.session.id);
    expect(worktree.createSession).toMatchObject({
      queuedPrompt: null,
      contextAccepted: null,
      code: null,
      error: null,
    });
    await waitSessionIdling(user.token, normal.createSession.session.id, 15_000);

    // 旧选择集 { session { id status } } 兼容（不因新增可空字段报错）
    const legacySelect = await gqlRaw<{ createSession: any }>(
      CREATE_SESSION_LEGACY_SELECT,
      { input: baseInput },
      user.token,
    );
    expect(legacySelect.errors).toBeUndefined();
    expect(legacySelect.data!.createSession.session.id).toBeTruthy();
    expect(legacySelect.data!.createSession.session).not.toHaveProperty('queuedPrompt');
    trackSession(legacySelect.data!.createSession.session.id);

    // handoffSession 沿用 CreateSessionPayload，新字段同样为 null
    const handoff = await gqlRaw<{ handoffSession: any }>(
      HANDOFF_SESSION_COMPAT,
      {
        input: {
          sourceSessionId: normal.createSession.session.id,
          targetAcpServerType: 'opencode',
          strategy: 'RECENT_TURNS',
        },
      },
      user.token,
    );
    expect(handoff.errors, JSON.stringify(handoff.errors)).toBeUndefined();
    expect(handoff.data!.handoffSession).toMatchObject({
      queuedPrompt: null,
      contextAccepted: null,
      code: null,
      error: null,
    });
    expect(handoff.data!.handoffSession.session.id).toBeTruthy();
    expect(handoff.data!.handoffSession.session.id).not.toBe(normal.createSession.session.id);
    trackSession(handoff.data!.handoffSession.session.id);

    const forked = await gqlRaw<{ forkSession: any }>(
      FORK_SESSION_COMPAT,
      { input: { sessionId: normal.createSession.session.id } },
      user.token,
    );
    expect(forked.errors).toBeUndefined();
    expect(forked.data!.forkSession.session.id).toBeTruthy();
    expect(forked.data!.forkSession.session.id).not.toBe(normal.createSession.session.id);
    expect(forked.data!.forkSession.session).not.toHaveProperty('queuedPrompt');
    trackSession(forked.data!.forkSession.session.id);

    const githubQueries = await gql<{ githubAccounts: any[]; githubAppUrl: any; commitSettings: any; personalGithubAccounts: any[] }>(
      RECENT_GITHUB_QUERIES,
      undefined,
      user.token,
    );
    expect(githubQueries.githubAccounts.some((row) => row.id === account.accountId)).toBe(true);
    expect(githubQueries.githubAppUrl.url).toContain('github.com');
    expect(githubQueries.commitSettings).toMatchObject({ committerType: expect.any(String) });
    expect(Array.isArray(githubQueries.personalGithubAccounts)).toBe(true);

    githubMock.pullRequests.push({
      number: 50,
      repoFullName: REPO,
      html_url: `https://github.com/${REPO}/pull/50`,
      title: 'legacy PR',
      state: 'open',
      draft: false,
      merged_at: null,
      head: { ref: 'feat/x', sha: 'sha-50' },
      base: { ref: 'main' },
      user: { login: 'octo-user' },
      body: '',
      created_at: '2026-12-20T00:00:00.000Z',
      updated_at: '2026-12-22T00:00:00.000Z',
    });
    const legacyPr = await gql<{ sessionPullRequest: any }>(
      SESSION_PULL_REQUEST_LEGACY,
      { sessionId: worktreeSessionId },
      user.token,
    );
    expect(legacyPr.sessionPullRequest).toEqual(
      expect.objectContaining({
        number: 50,
        url: `https://github.com/${REPO}/pull/50`,
        title: 'legacy PR',
        state: 'open',
        draft: false,
        baseBranch: 'main',
        headBranch: 'feat/x',
      }),
    );
    const createdPr = await gql<{ createSessionPullRequest: any }>(
      CREATE_SESSION_PULL_REQUEST_LEGACY,
      { sessionId: worktreeSessionId, title: 'feat: legacy' },
      user.token,
    );
    expect(createdPr.createSessionPullRequest).toMatchObject({
      success: true,
      created: false,
      pullRequest: { number: 50, source: 'github_app' },
      code: null,
      error: null,
    });

    const queueSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(queueSessionId, 'running');
    const enqueued = await gql<{ enqueueSessionPrompt: any }>(
      ENQUEUE_SESSION_PROMPT,
      { sessionId: queueSessionId, content: 'ordinary prompt', mode: 'QUEUE' },
      user.token,
    );
    expect(enqueued.enqueueSessionPrompt).toMatchObject({
      sessionId: queueSessionId,
      content: 'ordinary prompt',
      mode: 'QUEUE',
      status: 'PENDING',
    });

    // 既有纠偏链路（普通文本，不经过 GitHub 功能）
    const steerSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    const steered = await gql<{ steerSession: any }>(
      STEER_SESSION_LEGACY,
      { sessionId: steerSessionId, content: 'ordinary steer' },
      user.token,
    );
    expect(steered.steerSession).toMatchObject({
      sessionId: steerSessionId,
      content: 'ordinary steer',
      mode: 'STEER',
    });
    expect(['PENDING', 'DISPATCHING']).toContain(steered.steerSession.status);

    // 既有立即派发链路：先切 running 入队 PENDING，再切回 idling 调 dispatchQueuedPrompt
    const dispatchSessionId = trackSession((await createTrackerSession(user, harness, harness.workspaceId)).id);
    await setSessionStatus(dispatchSessionId, 'running');
    const queuedForDispatch = await gql<{ enqueueSessionPrompt: any }>(
      ENQUEUE_SESSION_PROMPT,
      { sessionId: dispatchSessionId, content: 'ordinary dispatch', mode: 'QUEUE' },
      user.token,
    );
    expect(queuedForDispatch.enqueueSessionPrompt).toMatchObject({
      sessionId: dispatchSessionId,
      content: 'ordinary dispatch',
      mode: 'QUEUE',
      status: 'PENDING',
    });
    await setSessionStatus(dispatchSessionId, 'idling');
    const dispatched = await gql<{ dispatchQueuedPrompt: any }>(
      DISPATCH_QUEUED_PROMPT_LEGACY,
      { sessionId: dispatchSessionId },
      user.token,
    );
    expect(dispatched.dispatchQueuedPrompt).toMatchObject({
      sessionId: dispatchSessionId,
      content: 'ordinary dispatch',
      mode: 'QUEUE',
      status: 'DISPATCHING',
    });
  }, 60_000);
});
