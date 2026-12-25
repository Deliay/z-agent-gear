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
  FORK_SESSION_COMPAT,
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
    started_at: input.startedAt ?? now,
    completed_at: input.completedAt ?? now,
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
    additions: 12,
    deletions: 3,
    changedFiles: 2,
    commits: 1,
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
  it('API-GH1 工作目录 → 仓库发现：App 授权命中与纯本地 gh 可浏览（binding 优先）', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const workspacePath = `/home/fake/owner/bound`;
    const harness = await createHarness(user, {
      tag: 'gh1',
      workspacePaths: [workspacePath],
      defaultOrigin: 'git@github.com:owner/other.git',
    });
    const account = await seedAccount(user, appAccountInput('owner/bound'));
    const bindingId = await seedBindingForWorkspace({
      user,
      controllerId: harness.controllerId,
      workspacePath,
      repoFullName: 'owner/bound',
      accountId: account.accountId,
    });
    cleanup.bindingIds!.push(bindingId);

    const app = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId },
      user.token,
    );
    expect(app.workingDirectoryGitHubRepo).toEqual({
      repoFullName: 'owner/bound',
      source: 'GITHUB_APP',
      canBrowse: true,
      code: null,
    });

    await cleanupTrackerResources({ accounts: [cleanup.accounts!.pop()!] });
    const gh = await gql<{ workingDirectoryGitHubRepo: any }>(
      WORKING_DIRECTORY_GITHUB_REPO,
      { controllerId: harness.controllerId, workingDirectoryId: harness.workspaceId },
      user.token,
    );
    expect(gh.workingDirectoryGitHubRepo).toEqual({
      repoFullName: 'owner/bound',
      source: 'GH_CLI',
      canBrowse: true,
      code: null,
    });
  });

  it('API-GH2 仓库授权边界、未绑定/未认证与参数校验', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const unauth = await gqlRaw(REPO_ISSUES, { repoFullName: REPO });
    expect(unauth.errors?.[0]?.message).toBe('Not authenticated');

    const user = await newUser();
    const account = await seedAccount(user, appAccountInput(REPO));
    const other = await gqlError(REPO_ISSUES, repoIssuesVars({ repoFullName: 'owner/other' }), user.token);
    expect(other.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(other.message).not.toContain('owner/other');

    const noAccount = await newUser();
    const notBound = await gqlError(REPO_ISSUES, repoIssuesVars(), noAccount.token);
    expect(notBound.code).toBe('GITHUB_NOT_BOUND');
    expect(account.accountId).toBeTruthy();

    const invalid = await gqlError(REPO_ISSUES, repoIssuesVars({ repoFullName: 'bad' }), user.token);
    expect(invalid.code).toBe('GITHUB_VALIDATION_ERROR');
    const pair = await gqlError(
      REPO_ISSUES,
      repoIssuesVars({ controllerId: 'ctrl-only' }),
      user.token,
    );
    expect(pair.code).toBe('GITHUB_VALIDATION_ERROR');
  });

  it('API-GH3 App 通道 Issue 列表：GraphQL 游标分页、状态筛选、多标签 AND、排除 PR', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({
      number: 1,
      title: 'open both labels latest',
      state: 'OPEN',
      labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'p1', color: 'b60205' }],
      updatedAt: '2026-12-21T05:00:00.000Z',
    });
    githubMock.seedIssue({
      number: 2,
      title: 'open only bug',
      state: 'OPEN',
      labels: [{ name: 'bug' }],
      updatedAt: '2026-12-21T04:00:00.000Z',
    });
    githubMock.seedIssue({
      number: 3,
      title: 'closed both labels',
      state: 'CLOSED',
      labels: [{ name: 'bug' }, { name: 'p1' }],
      updatedAt: '2026-12-21T03:00:00.000Z',
    });
    githubMock.seedIssue({
      number: 4,
      title: 'open both labels older',
      state: 'OPEN',
      labels: [{ name: 'bug' }, { name: 'p1' }],
      updatedAt: '2026-12-21T02:00:00.000Z',
    });

    const page1 = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', labels: ['bug', 'p1'], page: 1, perPage: 1 }),
      user.token,
    );
    expect(page1.repoIssues).toMatchObject({
      page: 1,
      perPage: 1,
      hasMore: true,
      source: 'GITHUB_APP',
    });
    expect(page1.repoIssues.items.map((item: any) => item.number)).toEqual([1]);
    expect(page1.repoIssues.items[0]).toMatchObject({
      repoFullName: REPO,
      title: 'open both labels latest',
      state: 'OPEN',
      commentCount: 0,
    });
    expect(page1.repoIssues.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const page2 = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'OPEN', labels: ['bug', 'p1'], page: 2, perPage: 1 }),
      user.token,
    );
    expect(page2.repoIssues.items.map((item: any) => item.number)).toEqual([4]);
    expect(page2.repoIssues.hasMore).toBe(false);

    const closed = await gql<{ repoIssues: any }>(
      REPO_ISSUES,
      repoIssuesVars({ state: 'CLOSED', labels: ['p1'] }),
      user.token,
    );
    expect(closed.repoIssues.items.map((item: any) => item.number)).toEqual([3]);
    expect(closed.repoIssues.items[0].state).toBe('CLOSED');
  });

  it('API-GH4 App 通道 Issue 详情：作者/标签/正文/评论排序/100 截断/Issue 404 映射', async (ctx) => {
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

    const missing = await gqlError(
      REPO_ISSUE_DETAIL,
      { repoFullName: REPO, number: 9999 },
      user.token,
    );
    expect(missing.code).toBe('GITHUB_ISSUE_NOT_FOUND');
  });

  it('API-GH5 App 通道 PR 列表：Link rel=next 精确分页、state=all/closed、merged/draft 归一', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedPullRequest({
      number: 10, headBranch: 'feat/open', baseBranch: 'main', title: 'open draft', state: 'open', draft: true,
      headSha: 's10', updatedAt: '2026-12-21T05:00:00.000Z',
    });
    githubMock.seedPullRequest({
      number: 11, headBranch: 'feat/closed', baseBranch: 'main', title: 'closed pr', state: 'closed',
      headSha: 's11', updatedAt: '2026-12-21T02:00:00.000Z',
    });
    githubMock.seedPullRequest({
      number: 12, headBranch: 'feat/merged', baseBranch: 'main', title: 'merged pr', state: 'closed', merged: true,
      headSha: 's12', updatedAt: '2026-12-21T04:00:00.000Z',
    });
    githubMock.seedPullRequest({
      number: 13, headBranch: 'feat/old', baseBranch: 'main', title: 'open old', state: 'open',
      headSha: 's13', updatedAt: '2026-12-21T01:00:00.000Z',
    });

    const page1 = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 1, perPage: 2 },
      user.token,
    );
    expect(page1.repoPullRequests).toMatchObject({ page: 1, perPage: 2, hasMore: true, source: 'GITHUB_APP' });
    expect(page1.repoPullRequests.items.map((item: any) => item.number)).toEqual([10, 12]);
    expect(page1.repoPullRequests.items[0]).toMatchObject({ state: 'OPEN', draft: true, headBranch: 'feat/open' });
    expect(page1.repoPullRequests.items[1]).toMatchObject({ state: 'MERGED', draft: false });

    const page2 = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'ALL', page: 2, perPage: 2 },
      user.token,
    );
    expect(page2.repoPullRequests.items.map((item: any) => item.number)).toEqual([11, 13]);
    expect(page2.repoPullRequests.hasMore).toBe(false);

    const closed = await gql<{ repoPullRequests: any }>(
      REPO_PULL_REQUESTS,
      { repoFullName: REPO, state: 'CLOSED', page: 1, perPage: 10 },
      user.token,
    );
    expect(closed.repoPullRequests.items.map((item: any) => [item.number, item.state])).toEqual([
      [12, 'MERGED'],
      [11, 'CLOSED'],
    ]);
  });

  it('API-GH6 App 通道 PR 详情：统计/评论/Threads/Checks 排序/2KB 摘录/100 截断/无 commentsTruncated', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    seedPr42(githubMock, {
      body: 'PR body markdown',
      threads: [
        {
          id: 'TH_1', path: 'src/a.ts', line: null, originalLine: 10,
          diffHunk: '@@ -1,3 +1,4 @@\n+const x = 1;',
          isResolved: false, isOutdated: true,
          comments: [
            { id: 'PRRC_LATE', authorLogin: 'author', body: 'Will fix', createdAt: '2026-12-21T04:00:00.000Z' },
            { id: 'PRRC_EARLY', authorLogin: 'reviewer', body: 'Please rename x', createdAt: '2026-12-20T03:00:00.000Z' },
          ],
        },
      ],
      checkRuns: [
        { id: 9002, name: 'lint', status: 'completed', conclusion: 'success', summary: 'ok', completedAt: '2026-12-21T03:00:00.000Z' },
        {
          id: 9001, name: 'build', status: 'completed', conclusion: 'failure',
          summary: `FAIL ${'摘'.repeat(3000)}`,
          detailsUrl: `https://github.com/${REPO}/actions/runs/77/job/123`,
          completedAt: '2026-12-21T02:00:00.000Z',
        },
        { id: 9003, name: 'test', status: 'in_progress', conclusion: null, summary: null },
      ],
      comments: [
        { id: 1, user: { login: 'reviewer' }, body: 'issue comment later', created_at: '2026-12-21T01:00:00.000Z', updated_at: '2026-12-21T01:00:00.000Z' },
        { id: 2, user: { login: 'octo' }, body: 'issue comment early', created_at: '2026-12-20T01:00:00.000Z', updated_at: '2026-12-20T01:00:00.000Z' },
      ],
    });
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
      changedFiles: 2,
      commits: 1,
      reviewThreadsTruncated: false,
      checkRunsTruncated: false,
    });
    expect(d.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(d.pullRequest).toMatchObject({ number: 42, title: 'Add issue panel', state: 'OPEN', draft: false });
    expect(d).not.toHaveProperty('commentsTruncated');
    expect(d.comments.map((c: any) => c.id)).toEqual(['2', '1']);
    expect(d.reviewThreads).toHaveLength(1);
    expect(d.reviewThreads[0]).toMatchObject({
      id: 'TH_1', path: 'src/a.ts', line: 10, body: 'Please rename x', authorLogin: 'reviewer', isResolved: false, isOutdated: true,
    });
    expect(d.reviewThreads[0].comments.map((c: any) => c.id)).toEqual(['PRRC_EARLY', 'PRRC_LATE']);
    expect(d.checkRuns.map((c: any) => c.id)).toEqual(['9001', '9002', '9003']);
    expect(d.checkRuns[0].failureExcerpt).toContain('…（已截断）');
    expect(Buffer.byteLength(d.checkRuns[0].failureExcerpt, 'utf8')).toBeLessThanOrEqual(2048);

    // 101 Threads + 101 Checks 截断标志（更新同 PR 的 head sha 与嵌套数据）
    const pr = githubMock.pullRequests.find((entry) => entry.number === 42)!;
    pr.head.sha = 'sha-43';
    (pr as any).reviewThreads = Array.from({ length: 101 }, (_, i) => ({
      id: `TH_${i}`, path: 'a.ts', line: i + 1, diffHunk: '@@', isResolved: false, comments: [],
    }));
    for (let i = 0; i < 101; i += 1) {
      pushCheckRun(githubMock, {
        id: 10000 + i,
        name: `check-${i}`,
        headSha: 'sha-43',
        status: 'completed',
        conclusion: 'success',
        summary: 'ok',
      });
    }
    const truncated = await gql<{ repoPullRequestDetail: any }>(
      REPO_PULL_REQUEST_DETAIL,
      { repoFullName: REPO, number: 42, refresh: true },
      user.token,
    );
    expect(truncated.repoPullRequestDetail.reviewThreads).toHaveLength(100);
    expect(truncated.repoPullRequestDetail.reviewThreadsTruncated).toBe(true);
    expect(truncated.repoPullRequestDetail.checkRuns).toHaveLength(100);
    expect(truncated.repoPullRequestDetail.checkRunsTruncated).toBe(true);
  });

  it('API-GH7 App 缓存键/30s·60s TTL/refresh 穿透/失败不覆盖/非法值丢弃/无负缓存', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO));
    githubMock.seedIssue({ number: 7, title: 'cache issue', state: 'OPEN' });
    seedPr42(githubMock);

    const args = repoIssuesVars();
    const first = await gql<{ repoIssues: any }>(REPO_ISSUES, args, user.token);
    const graphqlCalls = () => githubMock!.calls.filter((call) => call.path === '/graphql').length;
    const afterFirst = graphqlCalls();
    const second = await gql<{ repoIssues: any }>(REPO_ISSUES, args, user.token);
    expect(graphqlCalls()).toBe(afterFirst);
    expect(second.repoIssues.fetchedAt).toBe(first.repoIssues.fetchedAt);

    const redis = getRedis();
    const keys = await redis.keys('github:tracker:*');
    const appListKey = keys.find((key) => key.startsWith('github:tracker:app:') && key.includes(`:${REPO}:issues:OPEN:`));
    expect(appListKey, JSON.stringify(keys)).toBeTruthy();
    const ttl = await redis.ttl(appListKey!);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);

    await gql(REPO_PULL_REQUEST_DETAIL, { repoFullName: REPO, number: 42 }, user.token);
    const detailKey = (await redis.keys('github:tracker:app:*')).find((key) => key.includes(`:${REPO}:pr:42`));
    expect(detailKey).toBeTruthy();
    const detailTtl = await redis.ttl(detailKey!);
    expect(detailTtl).toBeGreaterThan(0);
    expect(detailTtl).toBeLessThanOrEqual(60);

    const beforeRefresh = graphqlCalls();
    await gql(REPO_ISSUES, { ...args, refresh: true }, user.token);
    expect(graphqlCalls()).toBeGreaterThan(beforeRefresh);

    githubMock.failNextWithHeaders(500, {}, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const failed = await gqlError(REPO_ISSUES, { ...args, refresh: true }, user.token);
    expect(failed.code).toBe('GITHUB_UPSTREAM_ERROR');
    expect(JSON.stringify(failed.errors)).not.toContain('SECRET_UPSTREAM_BODY_MARKER');
    expect(await redis.exists(appListKey!)).toBe(1);
    const callsAfterFail = graphqlCalls();
    await gql(REPO_ISSUES, args, user.token);
    expect(graphqlCalls()).toBe(callsAfterFail);

    // 非法缓存结构丢弃重拉
    const invalidKey = (await redis.keys('github:tracker:app:*')).find((key) => key.includes(`:${REPO}:issues:OPEN:`));
    await redis.set(invalidKey!, JSON.stringify({ data: { items: 'bad' }, fetchedAt: '2026-01-01T00:00:00.000Z', source: 'GITHUB_APP' }), 'EX', 30);
    const beforeBad = graphqlCalls();
    await gql(REPO_ISSUES, args, user.token);
    expect(graphqlCalls()).toBeGreaterThan(beforeBad);

    // 未授权不读不写负缓存（B 仅授权另一仓库，仍先过授权）
    const otherUser = await newUser();
    await seedAccount(otherUser, appAccountInput('owner/other'));
    const unauthorized = await gqlError(REPO_ISSUES, args, otherUser.token);
    expect(unauthorized.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    const userKeys = await redis.keys(`github:tracker:app:*${otherUser.userId}*`);
    expect(userKeys).toHaveLength(0);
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
    const checkStart = singleContent.indexOf('### [9011]');
    const threadStart = singleContent.indexOf('### [TH_0]');
    const threadHeading = singleContent.lastIndexOf('## 未解决 Review Threads', threadStart);
    expect(checkStart).toBeGreaterThan(-1);
    expect(threadStart).toBeGreaterThan(checkStart);
    expect(Buffer.byteLength(singleContent.slice(checkStart, threadHeading > checkStart ? threadHeading : threadStart), 'utf8')).toBeLessThanOrEqual(8192);
    expect(Buffer.byteLength(singleContent.slice(threadStart), 'utf8')).toBeLessThanOrEqual(4096);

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
  }, 60_000);
});
