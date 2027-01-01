/**
 * 站内浏览 Issue 标签筛选：仓库标签列表 API 集成测试（API-LBL1~10）。
 *
 * 覆盖 agent-api GraphQL repoLabels、App 只读 REST 标签分页/归一/缓存/错误映射，
 * 以及 controller-api + fake controller 的 github:tracker label_list 只读回退与来源隔离。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import {
  HAS_SUITE_ENV,
  HAS_MONGO,
  HAS_REDIS,
  HAS_APP_SIGNING,
  gql,
  sleep,
  getDb,
  createFrontUser,
  setupTrackerHarness,
  seedGithubAccountFixture,
  updateInstallationFixture,
  startTrackerMockGitHub,
  TRACKER_PROTOCOL_FIXTURE,
  setControllerStatus,
  closeMongo,
  closeRedis,
  createTeamWorkspaceFixture,
  addTeamMember,
  getRedis,
  queryRepoLabels,
  setLabelTrackingResponder,
  readTrackerRedisKeys,
  cleanupLabelFixtures,
  type FrontUser,
  type TrackerHarness,
  type TrackerCleanupResources,
} from './github-tracker-support.js';
import type { MockGitHubServer, MockIssueLabelSeed } from '../mock-github-server.js';

const MISSING_ENV: string[] = [];
if (!process.env.API_URL) MISSING_ENV.push('API_URL');
if (!process.env.CONTROLLER_API_URL) MISSING_ENV.push('CONTROLLER_API_URL');
if (!process.env.INTERNAL_API_TOKEN) MISSING_ENV.push('INTERNAL_API_TOKEN');
if (!process.env.MONGODB_URI) MISSING_ENV.push('MONGODB_URI');
if (!process.env.REDIS_URL) MISSING_ENV.push('REDIS_URL');
if (!process.env.GITHUB_API_BASE) MISSING_ENV.push('GITHUB_API_BASE');

const RUN_SUITE = HAS_SUITE_ENV && MISSING_ENV.length === 0;
const REPO = 'owner/repo';

interface LabelItem {
  name: string;
  color: string | null;
  description: string | null;
}

interface LabelList {
  items: LabelItem[];
  source: 'GITHUB_APP' | 'GH_CLI';
  fetchedAt: string;
  truncated: boolean;
}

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
  for (const key of [
    'harnesses',
    'controllerIds',
    'workspaceIds',
    'sessionIds',
    'accounts',
    'bindingIds',
    'redisSubstrings',
  ] as const) {
    const target = cleanup[key] as unknown[] | undefined;
    const source = partial[key] as unknown[] | undefined;
    if (target && source) target.push(...source);
  }
}

async function newUser(): Promise<FrontUser> {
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
  input: {
    workspaceId?: string;
    tenantId?: string;
    installations: Array<{
      installationId: number;
      accountLogin: string;
      accountType: 'User' | 'Organization';
      repos: Array<{ fullName: string; read?: boolean; write?: boolean }>;
    }>;
  },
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
    redisSubstrings: [user.userId],
  });
  return fixture;
}

function appAccountInput(
  repo: string = REPO,
  options: {
    installationId?: number;
    accountType?: 'User' | 'Organization';
    accountLogin?: string;
    read?: boolean;
  } = {},
) {
  return {
    installations: [
      {
        installationId: options.installationId ?? 800000 + Math.floor(Math.random() * 100000),
        accountLogin: options.accountLogin ?? 'octo-user',
        accountType: options.accountType ?? ('User' as const),
        repos: [{ fullName: repo, read: options.read !== false, write: false }],
      },
    ],
  };
}

function expectNoLeak(text: string): void {
  for (const marker of [
    'SECRET_UPSTREAM_BODY_MARKER',
    'SECRET_BODY_MARKER',
    'LEAK_CANARY',
    'mock-installation-token',
    'Bearer',
    'Authorization',
  ]) {
    expect(text).not.toContain(marker);
  }
}

function labelCallsFor(mock: MockGitHubServer, repoFullName: string = REPO): string[] {
  const prefix = `/repos/${repoFullName}/labels`;
  return mock.calls
    .filter((call) => call.method === 'GET' && call.path.startsWith(prefix))
    .map((call) => call.path);
}

async function labelsOk(
  userOrToken: FrontUser | string,
  input: {
    repoFullName: string;
    refresh?: boolean;
    controllerId?: string;
    workingDirectoryId?: string;
  },
  headers?: Record<string, string>,
): Promise<LabelList> {
  const body = await queryRepoLabels(input, userOrToken, headers);
  expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
  return body.data!.repoLabels as LabelList;
}

async function labelsErr(
  userOrToken: FrontUser | string,
  input: {
    repoFullName: string;
    refresh?: boolean;
    controllerId?: string;
    workingDirectoryId?: string;
  },
  headers?: Record<string, string>,
): Promise<{
  code?: string;
  message: string;
  errors: Array<{ message: string; extensions?: Record<string, any> }>;
}> {
  const body = await queryRepoLabels(input, userOrToken, headers);
  const errors = body.errors ?? [];
  return {
    code: errors[0]?.extensions?.code,
    message: errors[0]?.message ?? '',
    errors,
  };
}

async function clearLabelCacheFor(
  user: FrontUser,
  repoFullName: string = REPO,
  extraSubstrings: string[] = [],
): Promise<void> {
  if (!HAS_REDIS) return;
  const repoLower = repoFullName.toLowerCase();
  const keys = await getRedis().keys('github:tracker:*');
  const targets = keys.filter((key) => {
    if (!key.endsWith(`:${repoLower}:labels`)) return false;
    return [user.userId, user.tenantId, ...extraSubstrings].some((part) => key.includes(part));
  });
  if (targets.length) await getRedis().del(...targets);
}

async function labelKeysMatching(part: string): Promise<string[]> {
  const keys = await readTrackerRedisKeys('github:tracker:*');
  return keys.filter((key) => key.endsWith(':labels') && key.includes(part));
}

async function labelCacheKeysForUsers(users: FrontUser[], repoFullName: string = REPO): Promise<string[]> {
  const keys = await readTrackerRedisKeys('github:tracker:*');
  const suffix = `:${repoFullName.toLowerCase()}:labels`;
  return keys.filter(
    (key) =>
      key.endsWith(suffix) &&
      users.some((user) => key.includes(user.tenantId) || key.includes(user.userId)),
  );
}

beforeAll(async () => {
  if (!RUN_SUITE) return;
  githubMock = await startTrackerMockGitHub();
  if (!githubMock) throw new Error('failed to start mock GitHub server on GITHUB_API_BASE port');
});

beforeEach(() => {
  githubMock?.reset();
});

afterEach(async () => {
  if (!RUN_SUITE) return;
  await cleanupLabelFixtures({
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

describe.skipIf(!RUN_SUITE)(`GitHub Issue 标签筛选 API（skipped: ${MISSING_ENV.join(', ') || 'none'}）`, () => {
  it('API-LBL1 App 通道 repoLabels 基本读取与统一归一（名称/颜色/描述/去重/升序/空仓库）', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const account = await seedAccount(user, appAccountInput(REPO, { installationId: 1001, accountType: 'User', accountLogin: 'octo-user' }));
    githubMock.seedRepoLabels(REPO, [
      { name: ' beta ', color: '#00AAFF', description: ' 描述B ' },
      { name: 'Alpha', color: 'd73a4a', description: '   ' },
      { name: 'alpha', color: 'FFFFFF', description: '重复同名' },
      { name: '   ', color: '123456', description: '空名' },
      { name: 'x'.repeat(51), color: '123456', description: '超长名' },
      { name: 'gamma', color: 'red', description: 'bar' },
      { name: 'emoji😀', color: 'ABCDEF', description: `${'长'.repeat(205)}😀` },
      { name: 'no-desc', color: null, description: null },
    ]);
    await clearLabelCacheFor(user, REPO);
    const callsBefore = labelCallsFor(githubMock, REPO).length;
    const body = await queryRepoLabels({ repoFullName: REPO }, user);
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const labels = body.data!.repoLabels as LabelList;
    const expectedCacheKey = `github:tracker:app:${user.tenantId}:${account.workspaceId}:owner/repo:labels`;
    expect(await getRedis().exists(expectedCacheKey)).toBe(1);
    expect(await labelCacheKeysForUsers([user], REPO)).toEqual([expectedCacheKey]);
    expect(labels.source).toBe('GITHUB_APP');
    expect(labels.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Math.abs(Date.parse(labels.fetchedAt) - Date.now())).toBeLessThan(60_000);
    expect(labels.truncated).toBe(false);
    expect(labels.items.map((item) => item.name)).toEqual([
      'Alpha',
      'beta',
      'emoji😀',
      'gamma',
      'no-desc',
    ]);
    expect(labels.items[0]).toEqual({ name: 'Alpha', color: 'd73a4a', description: null });
    expect(labels.items[1]).toEqual({ name: 'beta', color: '00aaff', description: '描述B' });
    expect(labels.items[2].color).toBe('abcdef');
    expect(labels.items[2].description).not.toBeNull();
    expect(Array.from(labels.items[2].description!).length).toBeLessThanOrEqual(200);
    expect(labels.items[2].description).toContain('…（已截断）');
    expect(labels.items[2].description).not.toContain('\uFFFD');
    expect(labels.items[3]).toEqual({ name: 'gamma', color: null, description: 'bar' });
    expect(labels.items[4]).toEqual({ name: 'no-desc', color: null, description: null });
    for (const item of labels.items) {
      expect(Object.keys(item).sort()).toEqual(['color', 'description', 'name']);
    }
    const callsAfter = labelCallsFor(githubMock, REPO);
    expect(callsAfter.length).toBe(callsBefore + 1);
    expect(callsAfter.at(-1)).toBe('/repos/owner/repo/labels?per_page=100&page=1');
    expectNoLeak(JSON.stringify(body));

    // 空仓库
    githubMock.setRepoLabels(REPO, []);
    const empty = await labelsOk(user, { repoFullName: REPO, refresh: true });
    expect(empty).toMatchObject({ items: [], truncated: false, source: 'GITHUB_APP' });
  });

  it('API-LBL2 App 通道分页与上限：per_page=100、最多 5 页、短页/无 next 提前结束、第 5 页 next 截断', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO, { installationId: 1002 }));
    const makeLabels = (count: number): MockIssueLabelSeed[] =>
      Array.from({ length: count }, (_, index) => ({
        name: `label-${String(index).padStart(3, '0')}`,
        color: 'd73a4a',
        description: null,
      }));
    const scenarios: Array<{ count: number; expectedCalls: number; expectedItems: number; truncated: boolean }> = [
      { count: 250, expectedCalls: 3, expectedItems: 250, truncated: false },
      { count: 100, expectedCalls: 1, expectedItems: 100, truncated: false },
      { count: 500, expectedCalls: 5, expectedItems: 500, truncated: false },
      { count: 501, expectedCalls: 5, expectedItems: 500, truncated: true },
      { count: 550, expectedCalls: 5, expectedItems: 500, truncated: true },
    ];
    for (const scenario of scenarios) {
      await clearLabelCacheFor(user, REPO);
      githubMock.calls.length = 0;
      githubMock.setRepoLabels(REPO, makeLabels(scenario.count));
      const labels = await labelsOk(user, { repoFullName: REPO });
      expect(labels.items).toHaveLength(scenario.expectedItems);
      expect(labels.truncated).toBe(scenario.truncated);
      expect(labels.source).toBe('GITHUB_APP');
      const calls = labelCallsFor(githubMock, REPO);
      expect(calls).toHaveLength(scenario.expectedCalls);
      expect(calls).toEqual(
        Array.from(
          { length: scenario.expectedCalls },
          (_, index) => `/repos/owner/repo/labels?per_page=100&page=${index + 1}`,
        ),
      );
      expect(calls.every((url) => url.includes('per_page=100'))).toBe(true);
      expect(calls.some((url) => url.includes('page=6'))).toBe(false);
      expect(labels.items.length).toBeLessThanOrEqual(500);
      if (scenario.truncated) {
        expect(labels.items[0].name).toBe('label-000');
        expect(labels.items.at(-1)?.name).toBe('label-499');
      }
    }
  }, 60_000);

  it('API-LBL3 App 标签缓存：:labels 键/TTL 60s、命中、refresh 穿透、失败不覆盖、无负缓存', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    const account = await seedAccount(user, appAccountInput(REPO, { installationId: 1003 }));
    githubMock.seedRepoLabels(REPO, [
      { name: 'bug', color: 'd73a4a', description: '缺陷' },
      { name: 'p1', color: '00aaff', description: null },
    ]);
    await clearLabelCacheFor(user, REPO);
    const redis = getRedis();

    // ① 首次读取写缓存
    const first = await labelsOk(user, { repoFullName: REPO });
    const expectedCacheKey = `github:tracker:app:${user.tenantId}:${account.workspaceId}:owner/repo:labels`;
    const keysAfterFirst = (await readTrackerRedisKeys('github:tracker:*')).filter(
      (key) =>
        key.endsWith(':owner/repo:labels') &&
        key.startsWith('github:tracker:app:') &&
        (key.includes(user.tenantId) || key.includes(user.userId)),
    );
    expect(keysAfterFirst).toEqual([expectedCacheKey]);
    const cacheKey = keysAfterFirst[0];
    expect(cacheKey).toMatch(/^github:tracker:app:[^:]+:[^:]+:owner\/repo:labels$/);
    const ttl = await redis.ttl(cacheKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    expect(ttl).toBeGreaterThanOrEqual(50);
    const cachedRaw = (await redis.get(cacheKey))!;
    const cached = JSON.parse(cachedRaw);
    expect(cached.data.items).toHaveLength(2);
    expect(cached.data.truncated).toBe(false);
    expect(cached.fetchedAt).toBe(first.fetchedAt);
    expect(cached.source).toBe('GITHUB_APP');
    expect(cachedRaw).not.toContain('mock-installation-token');
    expect(cachedRaw).not.toContain('Authorization');
    const n1 = labelCallsFor(githubMock, REPO).length;
    expect(n1).toBeGreaterThanOrEqual(1);

    // ② 命中缓存
    const second = await labelsOk(user, { repoFullName: REPO });
    const n2 = labelCallsFor(githubMock, REPO).length;
    expect(n2).toBe(n1);
    expect(second.fetchedAt).toBe(first.fetchedAt);

    // ③ refresh 穿透并更新缓存
    githubMock.setRepoLabels(REPO, [
      { name: 'bug', color: 'd73a4a', description: '缺陷' },
      { name: 'p1', color: '00aaff', description: null },
      { name: 'enhancement', color: 'a2eeef', description: '新功能' },
    ]);
    await sleep(20);
    const third = await labelsOk(user, { repoFullName: REPO, refresh: true });
    const n3 = labelCallsFor(githubMock, REPO).length;
    expect(n3).toBe(n1 + 1);
    expect(third.items.map((item) => item.name)).toEqual(['bug', 'enhancement', 'p1']);
    expect(third.fetchedAt).not.toBe(first.fetchedAt);
    expect(Date.parse(third.fetchedAt)).toBeGreaterThanOrEqual(Date.parse(first.fetchedAt));
    const cachedThird = JSON.parse((await redis.get(cacheKey))!);
    expect(cachedThird.data.items.some((item: LabelItem) => item.name === 'enhancement')).toBe(true);
    expect(cachedThird.fetchedAt).toBe(third.fetchedAt);
    const refreshedTtl = await redis.ttl(cacheKey);
    expect(refreshedTtl).toBeGreaterThan(0);
    expect(refreshedTtl).toBeLessThanOrEqual(60);

    // ④ 失败不覆盖旧缓存
    const beforeFailureRaw = (await redis.get(cacheKey))!;
    githubMock.failNext(500, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const failed = await labelsErr(user, { repoFullName: REPO, refresh: true });
    expect(failed.code).toBe('GITHUB_UPSTREAM_ERROR');
    expectNoLeak(JSON.stringify(failed.errors));
    expect(await redis.get(cacheKey)).toBe(beforeFailureRaw);
    expect(await redis.get(cacheKey)).not.toContain('GITHUB_UPSTREAM_ERROR');
    const callsAfterFail = labelCallsFor(githubMock, REPO).length;
    const cacheFallback = await labelsOk(user, { repoFullName: REPO });
    expect(labelCallsFor(githubMock, REPO).length).toBe(callsAfterFail);
    expect(cacheFallback.fetchedAt).toBe(third.fetchedAt);
    expect(cacheFallback.items.some((item) => item.name === 'enhancement')).toBe(true);
    const recovered = await labelsOk(user, { repoFullName: REPO, refresh: true });
    expect(recovered.items.some((item) => item.name === 'enhancement')).toBe(true);

    // ⑤ 无旧缓存时上游失败不写负缓存
    const user2 = await newUser();
    const repoNoCache = 'owner/no-cache';
    await seedAccount(user2, appAccountInput(repoNoCache, { installationId: 1004 }));
    githubMock.seedRepoLabels(repoNoCache, [{ name: 'ok', color: '00ff00', description: null }]);
    // 预热只读 token 缓存（随后删除 :labels 键，失败注入将命中 /labels）
    await labelsOk(user2, { repoFullName: repoNoCache });
    await clearLabelCacheFor(user2, repoNoCache);
    expect(await labelKeysMatching(repoNoCache)).toHaveLength(0);
    githubMock.failNext(500, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const noCacheFailure = await labelsErr(user2, { repoFullName: repoNoCache });
    expect(noCacheFailure.code).toBe('GITHUB_UPSTREAM_ERROR');
    expectNoLeak(JSON.stringify(noCacheFailure.errors));
    expect(await labelKeysMatching(repoNoCache)).toHaveLength(0);
  }, 60_000);

  it('API-LBL4 授权边界、参数校验、多租户跨工作区与只读角色可读', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    githubMock.seedRepoLabels('owner/allowed', [{ name: 'allowed-label', color: '00aa00', description: null }]);
    githubMock.seedRepoLabels(REPO, [{ name: 'bug', color: 'd73a4a', description: null }]);

    // ① 未登录
    const unauth = await labelsErr('', { repoFullName: REPO });
    expect(unauth.message).toBe('Not authenticated');
    expect(labelCallsFor(githubMock, REPO)).toHaveLength(0);

    // ② 未绑定任何账号且无上下文
    const noAccountUser = await newUser();
    const notBound = await labelsErr(noAccountUser, { repoFullName: REPO });
    expect(notBound.code).toBe('GITHUB_NOT_BOUND');
    expect(labelCallsFor(githubMock, REPO)).toHaveLength(0);
    const errorSamples: unknown[] = [unauth, notBound];

    // ③ App 授权边界（allowed read=true / unread read=false / 未授权 / 不存在 / 跨工作区）
    const user = await newUser();
    await seedAccount(user, {
      installations: [
        {
          installationId: 1005,
          accountLogin: 'octo-user',
          accountType: 'User',
          repos: [
            { fullName: 'owner/allowed', read: true, write: false },
            { fullName: 'owner/unread', read: false, write: false },
          ],
        },
      ],
    });
    await clearLabelCacheFor(user, 'owner/allowed');
    const allowed = await labelsOk(user, { repoFullName: 'owner/allowed' });
    expect(allowed.source).toBe('GITHUB_APP');
    expect(allowed.items.map((item) => item.name)).toEqual(['allowed-label']);
    const upper = await labelsOk(user, { repoFullName: 'OWNER/ALLOWED' });
    expect(upper.source).toBe('GITHUB_APP');
    expect(upper.items.map((item) => item.name)).toEqual(['allowed-label']);

    const callsBeforeDenied = githubMock.calls.length;
    for (const deniedRepo of ['owner/other', 'nobody/none', 'owner/unread']) {
      const denied = await labelsErr(user, { repoFullName: deniedRepo });
      expect(denied.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
      expect(denied.message).toBe('repository is not authorized');
      errorSamples.push(denied);
    }
    expect(
      (await readTrackerRedisKeys('github:tracker:*')).filter((key) =>
        key.endsWith(':owner/unread:labels'),
      ),
    ).toHaveLength(0);
    // 跨工作区：在团队工作区可见账号只授权其他仓库，请求个人工作区已授权仓库统一未授权
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    cleanup.redisSubstrings!.push(team.tenantId, team.globalWorkspaceId, team.workspaceId);
    await seedAccount(user, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      installations: [
        {
          installationId: 1006,
          accountLogin: 'octo-team',
          accountType: 'Organization',
          repos: [{ fullName: 'team/only', read: true, write: false }],
        },
      ],
    });
    const crossWorkspace = await labelsErr(
      user,
      { repoFullName: 'owner/allowed' },
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(crossWorkspace.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(crossWorkspace.message).toBe('repository is not authorized');
    expect(githubMock.calls.length).toBe(callsBeforeDenied);
    errorSamples.push(crossWorkspace);

    // ④ 参数校验：非法 repo / 单边上下文（含一侧空串）
    const callsBeforeValidation = githubMock.calls.length;
    for (const badRepo of ['bad repo', 'a/b/c', '', '   ']) {
      const invalid = await labelsErr(user, { repoFullName: badRepo });
      expect(invalid.code).toBe('GITHUB_VALIDATION_ERROR');
      errorSamples.push(invalid);
    }
    const contextPairs: Array<{ controllerId?: string; workingDirectoryId?: string }> = [
      { controllerId: 'ctrl-only' },
      { workingDirectoryId: 'wd-only' },
      { controllerId: 'ctrl-only', workingDirectoryId: '' },
      { controllerId: '', workingDirectoryId: 'wd-only' },
    ];
    for (const pair of contextPairs) {
      const invalid = await labelsErr(user, { repoFullName: REPO, ...pair });
      expect(invalid.code).toBe('GITHUB_VALIDATION_ERROR');
      expect(invalid.message).toMatch(/controllerId and workingDirectoryId|invalid/i);
      errorSamples.push(invalid);
    }
    expect(githubMock.calls.length).toBe(callsBeforeValidation);
    expect(await labelKeysMatching(REPO)).toHaveLength(0);

    // ⑤ 双空串等价未提供；App 命中优先且不调用 gh
    const compat = await labelsOk(user, {
      repoFullName: 'owner/allowed',
      controllerId: '',
      workingDirectoryId: '',
    });
    expect(compat.source).toBe('GITHUB_APP');
    const appPriority = await labelsOk(user, {
      repoFullName: 'owner/allowed',
      controllerId: 'any-controller',
      workingDirectoryId: 'any-working-dir',
    });
    expect(appPriority.source).toBe('GITHUB_APP');

    // ⑥ 只读角色/全局只读工作区可读
    const dev = await newUser();
    const devTeam = await createTeamWorkspaceFixture(dev.token, dev.username, 'developer');
    cleanup.redisSubstrings!.push(devTeam.tenantId, devTeam.globalWorkspaceId, devTeam.workspaceId);
    githubMock.seedRepoLabels('owner/readonly', [{ name: 'ro-label', color: '123456', description: null }]);
    await seedAccount(dev, {
      workspaceId: devTeam.globalWorkspaceId,
      tenantId: devTeam.tenantId,
      installations: [
        {
          installationId: 1007,
          accountLogin: 'octo-readonly',
          accountType: 'Organization',
          repos: [{ fullName: 'owner/readonly', read: true, write: false }],
        },
      ],
    });
    const readonly = await labelsOk(
      dev,
      { repoFullName: 'owner/readonly' },
      { 'x-workspace-id': devTeam.globalWorkspaceId },
    );
    expect(readonly.source).toBe('GITHUB_APP');
    expect(readonly.items.map((item) => item.name)).toEqual(['ro-label']);
    const readonlyKey = `github:tracker:app:${devTeam.tenantId}:${devTeam.globalWorkspaceId}:owner/readonly:labels`;
    expect(await getRedis().exists(readonlyKey)).toBe(1);
    expectNoLeak(JSON.stringify([...errorSamples, allowed, upper, compat, appPriority, readonly]));
    expect(
      (await readTrackerRedisKeys('github:tracker:*')).filter((key) =>
        key.endsWith(':owner/unread:labels'),
      ),
    ).toHaveLength(0);
  }, 60_000);

  it('API-LBL5 权限不足/限流/上游错误映射、managementUrl 动态派生、retryAfterSeconds 与脱敏/无负缓存', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const userU = await newUser();
    const accountU = await seedAccount(userU, appAccountInput(REPO, {
      installationId: 123,
      accountLogin: 'octo-user',
      accountType: 'User',
    }));
    const userO = await newUser();
    await seedAccount(userO, appAccountInput(REPO, {
      installationId: 456,
      accountLogin: 'octo-org',
      accountType: 'Organization',
    }));
    githubMock.seedRepoLabels(REPO, [{ name: 'bug', color: 'd73a4a', description: 'desc' }]);
    const redis = getRedis();
    const errorBodies: unknown[] = [];

    // ① token 签发失败（User / Organization 两形态 managementUrl 动态派生）
    githubMock.setInstallationTokenFailure(422);
    const userTokenErr = await labelsErr(userU, { repoFullName: REPO });
    expect(userTokenErr.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(userTokenErr.errors[0].extensions?.managementUrl).toBe(
      'https://github.com/settings/installations/123',
    );
    errorBodies.push(userTokenErr.errors);
    const orgTokenErr = await labelsErr(userO, { repoFullName: REPO });
    expect(orgTokenErr.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(orgTokenErr.errors[0].extensions?.managementUrl).toBe(
      'https://github.com/organizations/octo-org/settings/installations/456',
    );
    errorBodies.push(orgTokenErr.errors);
    githubMock.setInstallationTokenFailure(null);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);

    // 预热只读 token 缓存（随后删除 :labels 缓存，确保后续 failNext 命中 /labels REST）
    await labelsOk(userU, { repoFullName: REPO });
    await labelsOk(userO, { repoFullName: REPO });
    const resetFailureState = async () => {
      await clearLabelCacheFor(userU, REPO);
      await clearLabelCacheFor(userO, REPO);
      expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    };

    // ② 403 权限类（无 rate limit 头）
    await resetFailureState();
    githubMock.failNext(403, 1, 'forbidden SECRET_UPSTREAM_BODY_MARKER');
    const forbidden = await labelsErr(userU, { repoFullName: REPO });
    expect(forbidden.code).toBe('GITHUB_SCOPE_INSUFFICIENT');
    expect(forbidden.errors[0].extensions?.managementUrl).toBe(
      'https://github.com/settings/installations/123',
    );
    errorBodies.push(forbidden.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    // ③ 429 + Retry-After
    githubMock.failNextWithHeaders(429, { 'retry-after': '17' }, 1, 'SECRET_BODY_MARKER');
    const rate429 = await labelsErr(userU, { repoFullName: REPO });
    expect(rate429.code).toBe('GITHUB_RATE_LIMITED');
    expect(rate429.errors[0].extensions?.retryAfterSeconds).toBe(17);
    errorBodies.push(rate429.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    // ④ 403 rate limit（x-ratelimit-reset）
    const resetEpoch = Math.floor(Date.now() / 1000) + 20;
    githubMock.failNextWithHeaders(
      403,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpoch) },
      1,
      'SECRET_BODY_MARKER',
    );
    const rateReset = await labelsErr(userU, { repoFullName: REPO });
    expect(rateReset.code).toBe('GITHUB_RATE_LIMITED');
    const retry = Number(rateReset.errors[0].extensions?.retryAfterSeconds);
    expect(typeof retry).toBe('number');
    expect(retry).toBeGreaterThanOrEqual(17);
    expect(retry).toBeLessThanOrEqual(23);
    errorBodies.push(rateReset.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    // ⑤ 5xx
    githubMock.failNext(500, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const upstream500 = await labelsErr(userU, { repoFullName: REPO });
    expect(upstream500.code).toBe('GITHUB_UPSTREAM_ERROR');
    errorBodies.push(upstream500.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();
    githubMock.failNext(502, 1, 'SECRET_UPSTREAM_BODY_MARKER');
    const upstream502 = await labelsErr(userO, { repoFullName: REPO });
    expect(upstream502.code).toBe('GITHUB_UPSTREAM_ERROR');
    errorBodies.push(upstream502.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    // ⑥ 200 非法 JSON / 非数组（均不得返回空列表假成功或写负缓存）
    githubMock.setLabelsInvalidJsonOnce();
    const invalidJson = await labelsErr(userU, { repoFullName: REPO });
    expect(invalidJson.code).toBe('GITHUB_UPSTREAM_ERROR');
    errorBodies.push(invalidJson.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    githubMock.setLabelsNonArrayOnce();
    const nonArray = await labelsErr(userU, { repoFullName: REPO });
    expect(nonArray.code).toBe('GITHUB_UPSTREAM_ERROR');
    errorBodies.push(nonArray.errors);
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);
    await resetFailureState();

    // ⑦ 全部错误脱敏 & 无负缓存
    const allErrorsJson = JSON.stringify(errorBodies);
    expectNoLeak(allErrorsJson);
    expect(allErrorsJson).not.toContain('/home/');
    for (const error of [userTokenErr, orgTokenErr, forbidden, rate429, rateReset, upstream500, upstream502, invalidJson, nonArray]) {
      expect(error.message.length).toBeLessThan(120);
    }
    expect(await labelCacheKeysForUsers([userU, userO], REPO)).toHaveLength(0);

    // ⑧ 清除失败注入后 refresh 恢复成功并写入缓存
    const recovered = await labelsOk(userU, { repoFullName: REPO, refresh: true });
    expect(recovered.source).toBe('GITHUB_APP');
    expect(recovered.items.map((item) => item.name)).toEqual(['bug']);
    const recoveredKey = `github:tracker:app:${userU.tenantId}:${accountU.workspaceId}:owner/repo:labels`;
    expect(await redis.exists(recoveredKey)).toBe(1);
    const recoveredTtl = await redis.ttl(recoveredKey);
    expect(recoveredTtl).toBeGreaterThan(0);
    expect(recoveredTtl).toBeLessThanOrEqual(60);
  }, 60_000);

  it('API-LBL6 gh 只读回退全链路：label_list 白名单载荷、结果键 DEL、来源 GH_CLI、:labels 缓存与归一/截断', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, {
      tag: 'lbl6',
      workspacePaths: ['/home/fake/project'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const redis = getRedis();
    const contextVars = {
      controllerId: harness.controllerId,
      workingDirectoryId: harness.workspaceId,
    };
    setLabelTrackingResponder(harness, {
      result: TRACKER_PROTOCOL_FIXTURE.results.label_list,
    });
    await clearLabelCacheFor(user, REPO);

    // ① 首次读取
    const first = await labelsOk(user, { repoFullName: REPO, ...contextVars });
    expect(first.source).toBe('GH_CLI');
    expect(first.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(first.truncated).toBe(false);
    expect(first.items).toEqual([
      { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
      { name: 'docs', color: null, description: null },
      { name: 'enhancement', color: '00aaff', description: 'New feature' },
    ]);
    const command = harness.trackerCommands.at(-1)!;
    expect(command).toMatchObject({
      type: 'github:tracker',
      requestId: expect.any(String),
      controllerId: harness.controllerId,
      path: '/home/fake/project',
      action: 'label_list',
      repoFullName: REPO,
    });
    expect(
      Object.keys(command).filter((key) => key !== '_meta').sort(),
    ).toEqual(['action', 'controllerId', 'path', 'repoFullName', 'requestId', 'type']);
    for (const forbidden of [
      'number',
      'state',
      'labels',
      'page',
      'perPage',
      'checkRunId',
      'jobId',
      'runId',
      'token',
      'Authorization',
    ]) {
      expect(command).not.toHaveProperty(forbidden);
    }
    expect(await redis.exists(`github:tracker:${String(command.requestId)}`)).toBe(0);
    const ghKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:${harness.workspaceId}:owner/repo:labels`;
    expect(await redis.exists(ghKey)).toBe(1);
    const ghTtl = await redis.ttl(ghKey);
    expect(ghTtl).toBeGreaterThan(0);
    expect(ghTtl).toBeLessThanOrEqual(60);
    const ghCacheRaw = (await redis.get(ghKey))!;
    const ghCache = JSON.parse(ghCacheRaw);
    expect(ghCache.source).toBe('GH_CLI');
    expect(ghCache.data.items).toHaveLength(3);
    expect(ghCache.data.truncated).toBe(false);
    expect(ghCache.fetchedAt).toBe(first.fetchedAt);
    expect(ghCacheRaw).not.toContain('mock-installation-token');
    expect(ghCacheRaw).not.toContain('Authorization');
    expect(ghCacheRaw).not.toContain('/home/fake/project');

    // ② 命中缓存不发新命令
    const commandsBeforeHit = harness.trackerCommands.length;
    const second = await labelsOk(user, { repoFullName: REPO, ...contextVars });
    expect(harness.trackerCommands.length).toBe(commandsBeforeHit);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.items).toEqual(first.items);

    // ③ refresh 穿透新 requestId、结果键再次 DEL、缓存覆盖
    await sleep(20);
    const third = await labelsOk(user, { repoFullName: REPO, ...contextVars, refresh: true });
    expect(harness.trackerCommands.length).toBe(commandsBeforeHit + 1);
    const refreshCommand = harness.trackerCommands.at(-1)!;
    expect(refreshCommand.requestId).not.toBe(command.requestId);
    expect(await redis.exists(`github:tracker:${String(refreshCommand.requestId)}`)).toBe(0);
    expect(third.fetchedAt).not.toBe(first.fetchedAt);
    const refreshedCache = JSON.parse((await redis.get(ghKey))!);
    expect(refreshedCache.fetchedAt).toBe(third.fetchedAt);
    const refreshTtl = await redis.ttl(ghKey);
    expect(refreshTtl).toBeGreaterThan(0);
    expect(refreshTtl).toBeLessThanOrEqual(60);
    expect(
      Object.keys(refreshCommand).filter((key) => key !== '_meta').sort(),
    ).toEqual(['action', 'controllerId', 'path', 'repoFullName', 'requestId', 'type']);

    // ④ 防御性归一
    setLabelTrackingResponder(harness, {
      result: {
        success: true,
        data: {
          items: [
            { name: ' beta ', color: '#00AAFF', description: ' 描述B ' },
            { name: 'Beta', color: 'FFFFFF', description: '重复' },
            { name: '', color: '123456', description: '空名' },
            { name: 'x'.repeat(51), color: '123456', description: '超长' },
            { name: 'gamma', color: 'red', description: `${'长'.repeat(205)}😀` },
          ],
          truncated: false,
        },
      },
    });
    await clearLabelCacheFor(user, REPO);
    const normalized = await labelsOk(user, { repoFullName: REPO, ...contextVars });
    expect(normalized.items.map((item) => item.name)).toEqual(['beta', 'gamma']);
    expect(normalized.items[0]).toEqual({ name: 'beta', color: '00aaff', description: '描述B' });
    expect(normalized.items[1].color).toBeNull();
    expect(Array.from(normalized.items[1].description!).length).toBeLessThanOrEqual(200);
    expect(normalized.items[1].description).toContain('…（已截断）');
    expect(normalized.items[1].description).not.toContain('\uFFFD');

    // ⑤ 501 条控制器结果 truncated:false → agent-api 仍切片 500 并置 truncated=true
    const raw501 = Array.from({ length: 501 }, (_, index) => ({
      name: `lbl-${String(index).padStart(3, '0')}`,
      color: 'd73a4a',
      description: null,
    }));
    setLabelTrackingResponder(harness, {
      result: { success: true, data: { items: raw501, truncated: false } },
    });
    await clearLabelCacheFor(user, REPO);
    const truncated = await labelsOk(user, { repoFullName: REPO, ...contextVars });
    expect(truncated.items).toHaveLength(500);
    expect(truncated.truncated).toBe(true);
    expect(truncated.items[0].name).toBe('lbl-000');
    expect(truncated.items.at(-1)?.name).toBe('lbl-499');

    // ⑥ 缓存键无会话上下文污染
    const labelKeys = (await readTrackerRedisKeys('github:tracker:*')).filter((key) =>
      key.includes(user.userId) && key.endsWith(':labels'),
    );
    expect(labelKeys.length).toBeGreaterThanOrEqual(1);
    for (const key of labelKeys) {
      expect(key).not.toContain('session:');
      expect(key.startsWith(`github:tracker:gh:${user.userId}:`)).toBe(true);
      expect(key).toMatch(/:owner\/repo:labels$/);
    }
  }, 40_000);

  it('API-LBL7 gh 回退边界与错误：仓库一致/归属/离线/静默超时/错误码/旧控制器降级/App 优先', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    const user = await newUser();
    const harness = await createHarness(user, {
      tag: 'lbl7',
      workspacePaths: ['/home/fake/project'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const redis = getRedis();
    const contextVars = {
      controllerId: harness.controllerId,
      workingDirectoryId: harness.workspaceId,
    };
    const ghKey = `github:tracker:gh:${user.userId}:${harness.controllerId}:${harness.workspaceId}:owner/repo:labels`;
    const labelCommandCount = () =>
      harness.trackerCommands.filter((command) => command.action === 'label_list').length;

    // ① 工作目录 origin 不一致
    harness.setDefaultOrigin('git@github.com:owner/other.git');
    const mismatch = await labelsErr(user, { repoFullName: REPO, ...contextVars });
    expect(mismatch.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(labelCommandCount()).toBe(0);
    expect(await redis.exists(ghKey)).toBe(0);
    harness.setDefaultOrigin('git@github.com:owner/repo.git');

    // ② 他用户使用 A 的工作目录/控制器
    const otherUser = await newUser();
    const foreign = await labelsErr(otherUser, { repoFullName: REPO, ...contextVars });
    expect(['Working directory not found', 'repository is not authorized']).toContain(foreign.message);
    expect(labelCommandCount()).toBe(0);
    expect(await redis.exists(`github:tracker:gh:${otherUser.userId}:${harness.controllerId}:${harness.workspaceId}:owner/repo:labels`)).toBe(0);

    // ③ 控制器离线
    await setControllerStatus(harness.controllerId, 'offline');
    const offline = await labelsErr(user, { repoFullName: REPO, ...contextVars, refresh: true });
    expect(offline.code).toBe('GITHUB_GH_UNAVAILABLE');
    expect(await redis.exists(ghKey)).toBe(0);
    await setControllerStatus(harness.controllerId, 'online');
    expect(labelCommandCount()).toBe(0);

    // ④ 静默超时（约 12s 上层，≤16s 返回）
    harness.setSilent(true);
    const started = Date.now();
    const timeout = await labelsErr(user, { repoFullName: REPO, ...contextVars, refresh: true });
    const elapsed = Date.now() - started;
    harness.setSilent(false);
    expect(timeout.code).toBe('GITHUB_GH_UNAVAILABLE');
    expect(elapsed).toBeLessThanOrEqual(16_000);
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(await redis.exists(ghKey)).toBe(0);
    expectNoLeak(JSON.stringify([mismatch, foreign, offline, timeout]));
    // 清理静默命令（无结果键）
    for (const command of harness.trackerCommands) {
      expect(await redis.exists(`github:tracker:${String(command.requestId)}`)).toBe(0);
    }

    // ⑤ 错误码映射
    const errors = TRACKER_PROTOCOL_FIXTURE.results.errors as Record<string, Record<string, unknown>>;
    const cases: Array<{ fixture: Record<string, unknown>; code: string; retry?: number }> = [
      { fixture: errors.GH_NOT_FOUND, code: 'GITHUB_REPO_NOT_AUTHORIZED' },
      { fixture: errors.GH_SCOPE_INSUFFICIENT, code: 'GITHUB_SCOPE_INSUFFICIENT' },
      { fixture: errors.GH_RATE_LIMITED, code: 'GITHUB_RATE_LIMITED', retry: 30 },
      { fixture: errors.GH_UNAVAILABLE, code: 'GITHUB_GH_UNAVAILABLE' },
      { fixture: errors.INVALID_PAYLOAD, code: 'GITHUB_UPSTREAM_ERROR' },
    ];
    for (const entry of cases) {
      await clearLabelCacheFor(user, REPO);
      setLabelTrackingResponder(harness, { result: entry.fixture });
      const beforeCommands = labelCommandCount();
      const failed = await labelsErr(user, { repoFullName: REPO, ...contextVars, refresh: true });
      expect(failed.code).toBe(entry.code);
      expect(failed.errors[0].extensions?.code).toBe(entry.code);
      if (entry.retry !== undefined) {
        expect(failed.errors[0].extensions?.retryAfterSeconds).toBe(entry.retry);
      }
      expect(labelCommandCount()).toBeGreaterThanOrEqual(beforeCommands + 1);
      expect(await redis.exists(ghKey)).toBe(0);
      const lastCommand = harness.trackerCommands.at(-1)!;
      expect(await redis.exists(`github:tracker:${String(lastCommand.requestId)}`)).toBe(0);
      const serialized = JSON.stringify(failed.errors);
      expectNoLeak(serialized);
      expect(serialized).not.toContain('/home/');
      expect(serialized).not.toMatch(/stderr/i);
    }

    // ⑥ App 优先：App 授权命中时即使带离线 gh 上下文也成功且不调用 label_list
    const userS = await newUser();
    const harnessS = await createHarness(userS, {
      tag: 'lbl7s',
      workspacePaths: ['/home/fake/s'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    await seedAccount(userS, appAccountInput(REPO, { installationId: 1008 }));
    githubMock.seedRepoLabels(REPO, [{ name: 'app-priority', color: '00aa00', description: null }]);
    await setControllerStatus(harnessS.controllerId, 'offline');
    const appPriority = await labelsOk(userS, {
      repoFullName: REPO,
      controllerId: harnessS.controllerId,
      workingDirectoryId: harnessS.workspaceId,
    });
    expect(appPriority.source).toBe('GITHUB_APP');
    expect(appPriority.items.map((item) => item.name)).toEqual(['app-priority']);
    expect(harnessS.trackerCommands.filter((command) => command.action === 'label_list')).toHaveLength(0);
  }, 40_000);

  it('API-LBL8 来源与作用域隔离：App 同工作区共享、gh 按用户/控制器/工作目录隔离、App/gh 不互通', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const redis = getRedis();

    // ① 团队工作区同租户成员 A/B 共享 App 缓存
    const memberA = await newUser();
    const memberB = await newUser();
    const team = await createTeamWorkspaceFixture(memberA.token, memberA.username, 'admin');
    cleanup.redisSubstrings!.push(team.tenantId, team.globalWorkspaceId, team.workspaceId);
    await addTeamMember(team.tenantId, memberB.username, 'developer');
    const sharedRepo = 'owner/lbl-shared';
    await seedAccount(memberA, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      installations: [
        {
          installationId: 1101,
          accountLogin: 'octo-team',
          accountType: 'Organization',
          repos: [{ fullName: sharedRepo, read: true, write: false }],
        },
      ],
    });
    githubMock.seedRepoLabels(sharedRepo, [
      { name: 'shared-a', color: '00aa00', description: null },
      { name: 'shared-b', color: '0000aa', description: null },
    ]);
    const sharedHeader = { 'x-workspace-id': team.globalWorkspaceId };
    githubMock.calls.length = 0;
    const sharedA = await labelsOk(memberA, { repoFullName: sharedRepo }, sharedHeader);
    expect(sharedA.source).toBe('GITHUB_APP');
    expect(sharedA.items.map((item) => item.name)).toEqual(['shared-a', 'shared-b']);
    const callsAfterA = labelCallsFor(githubMock, sharedRepo).length;
    expect(callsAfterA).toBe(1);
    const sharedB = await labelsOk(memberB, { repoFullName: sharedRepo }, sharedHeader);
    expect(sharedB).toMatchObject({ source: 'GITHUB_APP' });
    expect(sharedB.items).toEqual(sharedA.items);
    expect(sharedB.fetchedAt).toBe(sharedA.fetchedAt);
    expect(labelCallsFor(githubMock, sharedRepo).length).toBe(callsAfterA);
    const sharedAppKey = `github:tracker:app:${team.tenantId}:${team.globalWorkspaceId}:${sharedRepo}:labels`;
    expect(await redis.exists(sharedAppKey)).toBe(1);
    const appKeysForShared = (await redis.keys('github:tracker:app:*')).filter((key) =>
      key.includes(sharedRepo) && key.endsWith(':labels'),
    );
    expect(appKeysForShared).toEqual([sharedAppKey]);
    expect(appKeysForShared.some((key) => key.includes(memberA.userId) || key.includes(memberB.userId))).toBe(false);

    // ② gh 来源按用户/控制器/工作目录隔离
    const userC = await newUser();
    const harnessC = await createHarness(userC, {
      tag: 'lbl8c',
      workspacePaths: ['/home/fake/c1'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const userD = await newUser();
    const harnessD = await createHarness(userD, {
      tag: 'lbl8d',
      workspacePaths: ['/home/fake/d1'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    setLabelTrackingResponder(harnessC, {
      result: { success: true, data: { items: [{ name: 'label-c', color: 'aa0000', description: null }], truncated: false } },
    });
    setLabelTrackingResponder(harnessD, {
      result: { success: true, data: { items: [{ name: 'label-d', color: '00aa00', description: null }], truncated: false } },
    });
    const c1 = await labelsOk(userC, {
      repoFullName: REPO,
      controllerId: harnessC.controllerId,
      workingDirectoryId: harnessC.workspaceId,
    });
    expect(c1.items.map((item) => item.name)).toEqual(['label-c']);
    const d1 = await labelsOk(userD, {
      repoFullName: REPO,
      controllerId: harnessD.controllerId,
      workingDirectoryId: harnessD.workspaceId,
    });
    expect(d1.items.map((item) => item.name)).toEqual(['label-d']);
    const cKeyW1 = `github:tracker:gh:${userC.userId}:${harnessC.controllerId}:${harnessC.workspaceId}:owner/repo:labels`;
    const dKeyW1 = `github:tracker:gh:${userD.userId}:${harnessD.controllerId}:${harnessD.workspaceId}:owner/repo:labels`;
    expect(await redis.exists(cKeyW1)).toBe(1);
    expect(await redis.exists(dKeyW1)).toBe(1);
    expect(cKeyW1).not.toBe(dKeyW1);
    expect(harnessC.trackerCommands.filter((cmd) => cmd.action === 'label_list')).toHaveLength(1);
    expect(harnessD.trackerCommands.filter((cmd) => cmd.action === 'label_list')).toHaveLength(1);
    const c1Again = await labelsOk(userC, {
      repoFullName: REPO,
      controllerId: harnessC.controllerId,
      workingDirectoryId: harnessC.workspaceId,
    });
    expect(c1Again.items.map((item) => item.name)).toEqual(['label-c']);
    expect(harnessC.trackerCommands.filter((cmd) => cmd.action === 'label_list')).toHaveLength(1);

    // ③ 同用户 C 第二工作目录/控制器隔离
    const harnessC2 = await createHarness(userC, {
      tag: 'lbl8c2',
      workspacePaths: ['/home/fake/c2'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    setLabelTrackingResponder(harnessC2, {
      result: { success: true, data: { items: [{ name: 'label-w2', color: '0000aa', description: null }], truncated: false } },
    });
    const c2 = await labelsOk(userC, {
      repoFullName: REPO,
      controllerId: harnessC2.controllerId,
      workingDirectoryId: harnessC2.workspaceId,
    });
    expect(c2.items.map((item) => item.name)).toEqual(['label-w2']);
    const cKeyW2 = `github:tracker:gh:${userC.userId}:${harnessC2.controllerId}:${harnessC2.workspaceId}:owner/repo:labels`;
    expect(await redis.exists(cKeyW2)).toBe(1);
    expect(cKeyW2).not.toBe(cKeyW1);
    const c1Back = await labelsOk(userC, {
      repoFullName: REPO,
      controllerId: harnessC.controllerId,
      workingDirectoryId: harnessC.workspaceId,
    });
    expect(c1Back.items.map((item) => item.name)).toEqual(['label-c']);
    expect(harnessC.trackerCommands.filter((cmd) => cmd.action === 'label_list')).toHaveLength(1);

    // ④ App 与 gh 来源不互通
    const userE = await newUser();
    await seedAccount(userE, appAccountInput(REPO, { installationId: 1102 }));
    githubMock.seedRepoLabels(REPO, [{ name: 'app-label', color: 'abcdef', description: null }]);
    const eApp = await labelsOk(userE, { repoFullName: REPO });
    expect(eApp.source).toBe('GITHUB_APP');
    expect(eApp.items.map((item) => item.name)).toEqual(['app-label']);
    const appKeyE = (await redis.keys('github:tracker:app:*')).find(
      (key) =>
        key.includes(userE.tenantId) &&
        key.endsWith(`:owner/repo:labels`),
    );
    expect(appKeyE).toBeTruthy();
    expect(appKeyE).not.toBe(cKeyW1);
    expect(appKeyE).not.toBe(dKeyW1);

    // ⑤ 键值互不混用且无敏感信息
    const values = await Promise.all([
      redis.get(cKeyW1),
      redis.get(dKeyW1),
      redis.get(cKeyW2),
      redis.get(appKeyE!),
    ]);
    expect(values[0]).toContain('label-c');
    expect(values[0]).not.toContain('label-d');
    expect(values[0]).not.toContain('app-label');
    expect(values[1]).toContain('label-d');
    expect(values[1]).not.toContain('label-c');
    expect(values[2]).toContain('label-w2');
    expect(values[2]).not.toContain('label-c');
    expect(values[3]).toContain('app-label');
    expect(values[3]).not.toContain('label-c');
    for (const value of values) {
      expectNoLeak(String(value));
    }
  }, 60_000);

  it('API-LBL9 未授权不读/不写缓存、无负缓存与 Redis 键精确断言', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const redis = getRedis();
    githubMock.seedRepoLabels(REPO, [{ name: 'label-ok', color: '00aa00', description: 'ok' }]);
    githubMock.seedRepoLabels('other/repo', [{ name: 'other-label', color: 'aa0000', description: null }]);

    // ① A 成功写 App 缓存
    const userA = await newUser();
    const accountA = await seedAccount(userA, appAccountInput(REPO, { installationId: 1201 }));
    const aResult = await labelsOk(userA, { repoFullName: REPO });
    expect(aResult.items.map((item) => item.name)).toEqual(['label-ok']);
    const expectedAppKeyA = `github:tracker:app:${userA.tenantId}:${accountA.workspaceId}:owner/repo:labels`;
    const appKeyA = (await redis.keys('github:tracker:app:*')).find(
      (key) =>
        key.startsWith('github:tracker:app:') &&
        key.includes(userA.tenantId) &&
        key.endsWith(`:owner/repo:labels`),
    );
    expect(appKeyA).toBe(expectedAppKeyA);
    expect(appKeyA).toMatch(/^github:tracker:app:[^:]+:[^:]+:owner\/repo:labels$/);
    const appValueA = (await redis.get(appKeyA!))!;
    expect(appValueA).toContain('label-ok');

    // ② B 独立租户仅授权 other/repo；无账号用户 B0
    const userB = await newUser();
    await seedAccount(userB, appAccountInput('other/repo', { installationId: 1202 }));
    const callsBeforeB = labelCallsFor(githubMock, REPO).length;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bDenied = await labelsErr(userB, { repoFullName: REPO });
      expect(bDenied.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
      expect(bDenied.message).toBe('repository is not authorized');
      expect(JSON.stringify(bDenied.errors)).not.toContain('label-ok');
    }
    expect(labelCallsFor(githubMock, REPO).length).toBe(callsBeforeB);
    expect(
      (await redis.keys('github:tracker:app:*')).filter(
        (key) => key.includes(userB.tenantId) || key.includes(userB.userId),
      ),
    ).toHaveLength(0);

    const userB0 = await newUser();
    const b0 = await labelsErr(userB0, { repoFullName: REPO });
    expect(b0.code).toBe('GITHUB_NOT_BOUND');
    expect(labelCallsFor(githubMock, REPO).length).toBe(callsBeforeB);
    expect(
      (await redis.keys('github:tracker:*')).filter(
        (key) => (key.includes(userB0.tenantId) || key.includes(userB0.userId)) && key.endsWith(':labels'),
      ),
    ).toHaveLength(0);

    // ③ C 绑定账号但 read=false
    const userC = await newUser();
    const cAccount = await seedAccount(userC, appAccountInput(REPO, { installationId: 1203, read: false }));
    const callsBeforeC = labelCallsFor(githubMock, REPO).length;
    const cDenied = await labelsErr(userC, { repoFullName: REPO });
    expect(cDenied.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(labelCallsFor(githubMock, REPO).length).toBe(callsBeforeC);
    expect(
      (await redis.keys('github:tracker:*')).filter(
        (key) => (key.includes(userC.tenantId) || key.includes(userC.userId)) && key.endsWith(':labels'),
      ),
    ).toHaveLength(0);

    // ④ 权限变更后 C 立即成功（授权实时解析，无失败缓存）
    await updateInstallationFixture(cAccount.installationObjectIds[0], {
      repos: [
        {
          repoId: 9200,
          repoName: 'repo',
          fullName: REPO,
          private: false,
          permissions: { read: true, write: false },
        },
      ],
    });
    const cSuccess = await labelsOk(userC, { repoFullName: REPO });
    expect(cSuccess.source).toBe('GITHUB_APP');
    expect(cSuccess.items.map((item) => item.name)).toEqual(['label-ok']);
    const expectedKeyC = `github:tracker:app:${userC.tenantId}:${cAccount.workspaceId}:owner/repo:labels`;
    const keyC = (await redis.keys('github:tracker:app:*')).find(
      (key) =>
        key.includes(userC.tenantId) &&
        key.endsWith(':owner/repo:labels'),
    );
    expect(keyC).toBe(expectedKeyC);

    // ⑤ D gh 上下文成功写 gh 键；再请求未一致仓库无新命令、无键
    const userD = await newUser();
    const harnessD = await createHarness(userD, {
      tag: 'lbl9d',
      workspacePaths: ['/home/fake/d9'],
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    setLabelTrackingResponder(harnessD, {
      result: { success: true, data: { items: [{ name: 'label-d', color: '123456', description: null }], truncated: false } },
    });
    const dOk = await labelsOk(userD, {
      repoFullName: REPO,
      controllerId: harnessD.controllerId,
      workingDirectoryId: harnessD.workspaceId,
    });
    expect(dOk.items.map((item) => item.name)).toEqual(['label-d']);
    const ghKeyD = `github:tracker:gh:${userD.userId}:${harnessD.controllerId}:${harnessD.workspaceId}:owner/repo:labels`;
    expect(await redis.exists(ghKeyD)).toBe(1);
    const commandsBeforeOther = harnessD.trackerCommands.filter((cmd) => cmd.action === 'label_list').length;
    const dOther = await labelsErr(userD, {
      repoFullName: 'owner/other',
      controllerId: harnessD.controllerId,
      workingDirectoryId: harnessD.workspaceId,
    });
    expect(dOther.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(harnessD.trackerCommands.filter((cmd) => cmd.action === 'label_list').length).toBe(commandsBeforeOther);
    expect(
      (await redis.keys('github:tracker:*')).filter((key) => key.includes('owner/other:labels')),
    ).toHaveLength(0);

    // ⑥ 键名/TTL/键值断言
    const testKeys = (await redis.keys('github:tracker:*')).filter(
      (key) =>
        key.endsWith(':labels') &&
        [userA, userB, userC, userD].some(
          (user) => key.includes(user.userId) || key.includes(user.tenantId),
        ),
    );
    expect(testKeys.length).toBeGreaterThanOrEqual(3);
    for (const key of testKeys) {
      expect(key).toMatch(
        /^github:tracker:(app:[^:]+:[^:]+|gh:[^:]+:[^:]+:[^:]+):[^:]+:labels$/,
      );
      const keyTtl = await redis.ttl(key);
      expect(keyTtl).toBeGreaterThan(0);
      expect(keyTtl).toBeLessThanOrEqual(60);
      const value = String(await redis.get(key));
      expectNoLeak(value);
      expect(value).not.toContain('GITHUB_REPO_NOT_AUTHORIZED');
    }
    expect(testKeys).toContain(appKeyA);
    expect(testKeys).toContain(keyC);
    expect(testKeys).toContain(ghKeyD);
    expect(testKeys.some((key) => key.includes('other/repo'))).toBe(false);
  }, 60_000);

  it('API-LBL10 既有 Tracker 契约与标签筛选零回归（AND/大小写/详情/PR/无新集合与错误码）', async (ctx) => {
    if (!githubMock) { ctx.skip(); return; }
    if (!HAS_APP_SIGNING) { ctx.skip(); return; }
    const user = await newUser();
    await seedAccount(user, appAccountInput(REPO, { installationId: 1301 }));
    githubMock.seedRepoLabels(REPO, [
      { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
      { name: 'p1', color: 'b60205', description: null },
    ]);
    githubMock.seedIssue({
      number: 1,
      title: 'Issue with both',
      state: 'OPEN',
      labels: [
        { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
        { name: 'p1', color: 'b60205', description: null },
      ],
    });
    githubMock.seedIssue({
      number: 2,
      title: 'Issue with bug',
      state: 'OPEN',
      labels: [{ name: 'bug', color: 'd73a4a', description: 'Something is broken' }],
    });
    githubMock.seedIssue({
      number: 3,
      title: 'Issue with p1',
      state: 'OPEN',
      labels: [{ name: 'p1', color: 'b60205', description: null }],
    });
    githubMock.seedIssue({ number: 4, title: 'Issue no labels', state: 'OPEN', labels: [] });
    githubMock.seedPullRequest({
      number: 42,
      headBranch: 'feat/x',
      baseBranch: 'main',
      title: 'PR regression',
      state: 'open',
      repoFullName: REPO,
    });

    const repoIssues = `
      query RepoIssues(
        $repoFullName: String!, $state: RepoListState, $labels: [String!], $page: Int, $perPage: Int
      ) {
        repoIssues(repoFullName: $repoFullName, state: $state, labels: $labels, page: $page, perPage: $perPage) {
          items { id repoFullName number title state labels { name color description } }
          source fetchedAt
        }
      }
    `;
    // ① AND 语义
    const both = await gql<{ repoIssues: any }>(
      repoIssues,
      { repoFullName: REPO, state: 'OPEN', labels: ['bug', 'p1'], page: 1, perPage: 20 },
      user.token,
    );
    expect(both.repoIssues.source).toBe('GITHUB_APP');
    expect(both.repoIssues.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(both.repoIssues.items.map((item: any) => item.number)).toEqual([1]);
    for (const item of both.repoIssues.items) {
      for (const label of item.labels) {
        expect(Object.keys(label).sort()).toEqual(['color', 'description', 'name']);
      }
    }

    // ② 大小写变体 AND / 单标签
    const upperBoth = await gql<{ repoIssues: any }>(
      repoIssues,
      { repoFullName: REPO, state: 'OPEN', labels: ['BUG', 'P1'], page: 1, perPage: 20 },
      user.token,
    );
    expect(upperBoth.repoIssues.items.map((item: any) => item.number)).toEqual([1]);
    const single = await gql<{ repoIssues: any }>(
      repoIssues,
      { repoFullName: REPO, state: 'OPEN', labels: ['BUG'], page: 1, perPage: 20 },
      user.token,
    );
    expect(single.repoIssues.items.map((item: any) => item.number).sort()).toEqual([1, 2]);
    expect(single.repoIssues.items.map((item: any) => item.number)).not.toContain(3);
    expect(single.repoIssues.items.map((item: any) => item.number)).not.toContain(4);

    // ③ Issue 详情标签同形
    const detail = await gql<{ repoIssueDetail: any }>(
      `query Detail($repoFullName: String!, $number: Int!) {
        repoIssueDetail(repoFullName: $repoFullName, number: $number) {
          issue { number labels { name color description } }
          source fetchedAt commentsTruncated
        }
      }`,
      { repoFullName: REPO, number: 1 },
      user.token,
    );
    expect(detail.repoIssueDetail.issue.labels).toEqual([
      { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
      { name: 'p1', color: 'b60205', description: null },
    ]);

    // ④ repoLabels 与既有查询并列读取
    const labels = await labelsOk(user, { repoFullName: REPO });
    expect(labels.source).toBe('GITHUB_APP');
    expect(labels.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(labels.truncated).toBe(false);
    expect(labels.items).toEqual([
      { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
      { name: 'p1', color: 'b60205', description: null },
    ]);
    expect(labels.items.map((item) => Object.keys(item).sort())).toEqual([
      ['color', 'description', 'name'],
      ['color', 'description', 'name'],
    ]);

    // ⑤ Redis 键共存、TTL 正确；Mongo 无新集合
    const redis = getRedis();
    const appKeys = await redis.keys('github:tracker:app:*');
    const issuesKey = appKeys.find((key) =>
      key.includes(`:${REPO}:issues:OPEN:`) && key.endsWith(':1:20'),
    );
    const labelsKey = appKeys.find((key) => key.includes(user.tenantId) && key.endsWith(`:${REPO}:labels`));
    expect(issuesKey).toBeTruthy();
    expect(labelsKey).toBeTruthy();
    expect(issuesKey).not.toBe(labelsKey);
    const issuesTtl = await redis.ttl(issuesKey!);
    const labelsTtl = await redis.ttl(labelsKey!);
    expect(issuesTtl).toBeGreaterThan(0);
    expect(issuesTtl).toBeLessThanOrEqual(30);
    expect(labelsTtl).toBeGreaterThan(0);
    expect(labelsTtl).toBeLessThanOrEqual(60);
    expect(issuesKey).toMatch(/:owner\/repo:issues:OPEN:[a-f0-9]{12}:1:20$/);
    expect(labelsKey).toMatch(/:owner\/repo:labels$/);

    if (HAS_MONGO) {
      const db = await getDb();
      const collections = (await db.listCollections().toArray()).map((entry) => String(entry.name).toLowerCase());
      expect(collections).not.toContain('repolabels');
      expect(collections).not.toContain('labels');
    }

    // ⑥ PR 查询轻量回归 + 错误码枚举无新增
    const prs = await gql<{ repoPullRequests: any }>(
      `query PRs($repoFullName: String!, $state: RepoListState) {
        repoPullRequests(repoFullName: $repoFullName, state: $state) {
          items { number title state }
          source fetchedAt
        }
      }`,
      { repoFullName: REPO, state: 'ALL' },
      user.token,
    );
    expect(prs.repoPullRequests.source).toBe('GITHUB_APP');
    expect(prs.repoPullRequests.items.some((item: any) => item.number === 42)).toBe(true);
    const prDetail = await gql<{ repoPullRequestDetail: any }>(
      `query PRDetail($repoFullName: String!, $number: Int!) {
        repoPullRequestDetail(repoFullName: $repoFullName, number: $number) {
          pullRequest { number title state }
          source fetchedAt
        }
      }`,
      { repoFullName: REPO, number: 42 },
      user.token,
    );
    expect(prDetail.repoPullRequestDetail.pullRequest.number).toBe(42);
    expect(prDetail.repoPullRequestDetail.source).toBe('GITHUB_APP');

    const enumData = await gql<{ __type: { enumValues: Array<{ name: string }> } }>(
      `query ErrorCodes { __type(name: "GitHubTrackerErrorCode") { enumValues { name } } }`,
      {},
      user.token,
    );
    const enumNames = enumData.__type.enumValues.map((entry) => entry.name);
    expect(enumNames.sort()).toEqual([
      'CONTROLLER_UNAVAILABLE',
      'GITHUB_FEEDBACK_EMPTY',
      'GITHUB_FEEDBACK_STALE',
      'GITHUB_GH_UNAVAILABLE',
      'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED',
      'GITHUB_ISSUE_NOT_FOUND',
      'GITHUB_NOT_BOUND',
      'GITHUB_PR_NOT_FOUND',
      'GITHUB_RATE_LIMITED',
      'GITHUB_REPO_NOT_AUTHORIZED',
      'GITHUB_SCOPE_INSUFFICIENT',
      'GITHUB_UPSTREAM_ERROR',
      'GITHUB_VALIDATION_ERROR',
      'PR_SESSION_MISMATCH',
      'SESSION_NOT_WRITABLE',
    ]);
    expect(enumNames).not.toContain('GITHUB_REPO_NOT_FOUND');
  }, 60_000);
});
