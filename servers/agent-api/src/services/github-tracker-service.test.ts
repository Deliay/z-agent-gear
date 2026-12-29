import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));
vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(),
}));
vi.mock('./workspace-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workspace-context.js')>();
  return {
    ...actual,
    getWorkspaceContext: vi.fn(() => ({
      id: 'ws-1',
      tenantId: 'tenant-1',
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    })),
  };
});
vi.mock('./github-tracker-auth.js', () => ({
  resolveTrackerAuthorization: vi.fn(),
  resolveWorkingDirectoryContext: vi.fn(),
}));
vi.mock('./github.js', () => ({
  githubService: {
    fetchRepoIssuesGraphQL: vi.fn(),
    fetchRepoIssueDetail: vi.fn(),
    fetchRepoPullRequestsREST: vi.fn(),
    fetchRepoPullRequestDetail: vi.fn(),
    fetchCheckRunJobLogTail: vi.fn(),
    resolveRepoReadAuthorization: vi.fn(),
    parseActionsJobRef: vi.fn((url: string | null | undefined) => {
      const match = typeof url === 'string' ? url.match(/\/actions\/runs\/(\d+)\/job\/(\d+)/) : null;
      return match ? { runId: match[1], jobId: match[2] } : null;
    }),
  },
}));

import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { resolveTrackerAuthorization, resolveWorkingDirectoryContext } from './github-tracker-auth.js';
import { githubService } from './github.js';
import { GitHubTrackerService, trackerCacheKey } from './github-tracker-service.js';
import { GitHubTrackerError } from './github-tracker-errors.js';

const APP_AUTH = {
  source: 'GITHUB_APP' as const,
  repoFullName: 'owner/repo',
  accountId: 'acc-1',
  installationId: 123,
  managementUrl: 'https://github.com/organizations/octo-org/settings/installations/123',
};
const GH_AUTH = {
  source: 'GH_CLI' as const,
  repoFullName: 'owner/repo',
  controllerId: 'ctrl-1',
  path: '/home/fake/project',
  contextKey: 'wd-1',
  workingDirectoryId: 'wd-1',
};

const issueSummary = {
  id: 'I_1',
  repoFullName: 'owner/repo',
  number: 1,
  title: 'Issue one',
  state: 'OPEN' as const,
  authorLogin: 'octo',
  authorAvatarUrl: null,
  labels: [{ name: 'bug', color: 'd73a4a', description: null }],
  commentCount: 1,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-21T00:00:00.000Z',
  url: 'https://github.com/owner/repo/issues/1',
};
const issueDetail = {
  repoFullName: 'owner/repo',
  issue: issueSummary,
  body: 'body',
  comments: [
    {
      id: 'C_1',
      authorLogin: 'octo',
      authorAvatarUrl: null,
      body: 'comment',
      createdAt: '2026-12-20T01:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      url: null,
    },
  ],
  commentsTruncated: false,
};
const prSummary = {
  id: 'PR_1',
  repoFullName: 'owner/repo',
  number: 42,
  title: 'PR one',
  state: 'OPEN',
  draft: false,
  authorLogin: 'octo',
  authorAvatarUrl: null,
  headBranch: 'feat/x',
  baseBranch: 'main',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-21T00:00:00.000Z',
  url: 'https://github.com/owner/repo/pull/42',
};
const prDetail = {
  repoFullName: 'owner/repo',
  pullRequest: prSummary,
  body: 'pr body',
  additions: 1,
  deletions: 2,
  changedFiles: 1,
  commits: 1,
  comments: [],
  reviewThreads: [],
  checkRuns: [
    {
      id: '9002',
      name: 'test',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      summary: 'ok',
      failureExcerpt: 'ok',
      url: null,
      startedAt: null,
      completedAt: '2026-12-21T00:02:00.000Z',
    },
    {
      id: '9001',
      name: 'build',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      summary: 'failed',
      failureExcerpt: 'failed',
      url: 'https://github.com/owner/repo/actions/runs/77/job/123',
      startedAt: null,
      completedAt: '2026-12-21T00:01:00.000Z',
    },
  ],
  reviewThreadsTruncated: false,
  checkRunsTruncated: false,
};

const store = new Map<string, string>();
const setCalls: Array<{ key: string; value: string; ttl: unknown }> = [];
const redisMock = {
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: string, mode: string, ttl: unknown) => {
    store.set(key, value);
    setCalls.push({ key, value, ttl });
    return 'OK';
  }),
  del: vi.fn(async (key: string) => {
    store.delete(key);
    return 1;
  }),
};

function makeService(options: { ghTimeoutMs?: number } = {}) {
  return new GitHubTrackerService({
    ghTimeoutMs: options.ghTimeoutMs ?? 100,
    ghPollIntervalMs: 5,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  setCalls.length = 0;
  vi.mocked(getRedisClient).mockReturnValue(redisMock as never);
  vi.mocked(publish).mockResolvedValue(1);
});

describe('GitHubTrackerService 输入校验', () => {
  it('非法 repoFullName / page / perPage / labels / 成对参数拒绝且不触发授权/缓存', async () => {
    const service = makeService();
    await expect(
      service.repoIssues('user-1', { repoFullName: 'bad' }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.repoIssues('user-1', { repoFullName: 'owner/repo', page: 0 }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.repoIssues('user-1', { repoFullName: 'owner/repo', perPage: 51 }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.repoIssues('user-1', { repoFullName: 'owner/repo', labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.repoIssues('user-1', { repoFullName: 'owner/repo', controllerId: 'ctrl-1' }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    await expect(
      service.repoIssueDetail('user-1', { repoFullName: 'owner/repo', number: 0 }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    expect(resolveTrackerAuthorization).not.toHaveBeenCalled();
    expect(redisMock.get).not.toHaveBeenCalled();
  });
});

describe('GitHubTrackerService App 通道 + 缓存', () => {
  it('repoIssues 使用 app 来源隔离缓存键、30s TTL，命中缓存与 refresh 穿透，失败不覆盖缓存', async () => {
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(APP_AUTH);
    vi.mocked(githubService.fetchRepoIssuesGraphQL).mockResolvedValue({
      items: [issueSummary],
      page: 1,
      perPage: 20,
      hasMore: false,
    });
    const service = makeService();
    const args = {
      repoFullName: 'owner/repo',
      state: 'OPEN',
      labels: ['p1', 'bug'],
      page: 1,
      perPage: 20,
    };
    const first = await service.repoIssues('user-1', args);
    expect(first).toMatchObject({ source: 'GITHUB_APP', page: 1, perPage: 20, hasMore: false });
    expect(first.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const key = setCalls[0].key;
    expect(key).toMatch(/^github:tracker:app:tenant-1:ws-1:owner\/repo:issues:OPEN:[a-f0-9]{12}:1:20$/);
    expect(setCalls[0].ttl).toBe(30);
    expect(githubService.fetchRepoIssuesGraphQL).toHaveBeenCalledWith('acc-1', 'owner/repo', {
      state: 'OPEN',
      labels: ['p1', 'bug'],
      page: 1,
      perPage: 20,
      managementUrl: APP_AUTH.managementUrl,
    });

    const second = await service.repoIssues('user-1', args);
    expect(second).toMatchObject({ source: 'GITHUB_APP', items: [issueSummary] });
    expect(githubService.fetchRepoIssuesGraphQL).toHaveBeenCalledTimes(1);

    vi.mocked(githubService.fetchRepoIssuesGraphQL).mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_UPSTREAM_ERROR'),
    );
    await expect(service.repoIssues('user-1', { ...args, refresh: true })).rejects.toMatchObject({
      code: 'GITHUB_UPSTREAM_ERROR',
    });
    expect(store.has(key)).toBe(true);
    const cached = JSON.parse(store.get(key)!);
    expect(cached.data.items[0].number).toBe(1);
  });

  it('非法缓存结构/JSON 丢弃并重新拉取；Redis 读写异常降级直连', async () => {
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(APP_AUTH);
    vi.mocked(githubService.fetchRepoIssueDetail).mockResolvedValue(issueDetail);
    const service = makeService();
    const key = trackerCacheKey(APP_AUTH, 'user-1', {
      kind: 'issue',
      repoFullName: 'owner/repo',
      number: 1,
    });
    store.set(key, '{"data":{"bad":true},"fetchedAt":"x","source":"GITHUB_APP"}');
    // bad shape 会因 summarize 失败被丢弃并重新拉取
    const result = await service.repoIssueDetail('user-1', { repoFullName: 'OWNER/REPO', number: 1 });
    expect(result).toMatchObject({ source: 'GITHUB_APP', body: 'body', commentsTruncated: false });
    expect(result.comments).toHaveLength(1);
    expect(githubService.fetchRepoIssueDetail).toHaveBeenCalledWith(
      'acc-1',
      'OWNER/REPO',
      1,
      { managementUrl: APP_AUTH.managementUrl },
    );
    // 详情 TTL 60
    const detailSet = setCalls.find((call) => call.key.includes(':issue:1'));
    expect(detailSet?.ttl).toBe(60);

    redisMock.get.mockRejectedValueOnce(new Error('redis down'));
    const degraded = await service.repoIssueDetail('user-1', { repoFullName: 'owner/repo', number: 1, refresh: true });
    expect(degraded).toMatchObject({ source: 'GITHUB_APP', body: 'body' });
  });
});

describe('GitHubTrackerService gh 只读回退 + 结果键', () => {
  it('gh 回退 issue_list 发布白名单载荷、轮询结果键并读取后删除、缓存键含 userId/controller/context', async () => {
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(GH_AUTH);
    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const command = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(command.requestId)}`,
        JSON.stringify({
          success: true,
          data: { items: [issueSummary], page: 1, perPage: 20, hasMore: false },
        }),
      );
      return 1;
    });
    const service = makeService();
    const result = await service.repoIssues('user-1', {
      repoFullName: 'owner/repo',
      state: 'OPEN',
      labels: ['bug'],
      page: 1,
      perPage: 20,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
    expect(result).toMatchObject({ source: 'GH_CLI', items: [issueSummary] });
    const [channel, command] = vi.mocked(publish).mock.calls[0] as [string, Record<string, unknown>];
    expect(channel).toBe('session:command');
    expect(command).toMatchObject({
      type: 'github:tracker',
      controllerId: 'ctrl-1',
      path: '/home/fake/project',
      action: 'issue_list',
      repoFullName: 'owner/repo',
      state: 'open',
      labels: ['bug'],
      page: 1,
      perPage: 20,
    });
    expect(command.requestId).toEqual(expect.any(String));
    expect(Object.keys(command).sort()).toEqual(
      [
        'action',
        'controllerId',
        'labels',
        'page',
        'path',
        'perPage',
        'repoFullName',
        'requestId',
        'state',
        'type',
      ].sort(),
    );
    expect(store.has(`github:tracker:${String(command.requestId)}`)).toBe(false);
    const cacheKey = setCalls.find((call) => call.key.startsWith('github:tracker:gh:'))?.key;
    expect(cacheKey).toMatch(
      /^github:tracker:gh:user-1:ctrl-1:wd-1:owner\/repo:issues:OPEN:[a-f0-9]{12}:1:20$/,
    );
  });

  it('gh 结果码归一（限流 retryAfterSeconds）与静默超时归一 GITHUB_GH_UNAVAILABLE', async () => {
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(GH_AUTH);
    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const command = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(command.requestId)}`,
        JSON.stringify({ success: false, code: 'GH_RATE_LIMITED', retryAfterSeconds: 30 }),
      );
      return 1;
    });
    const service = makeService();
    await expect(
      service.repoPullRequests('user-1', {
        repoFullName: 'owner/repo',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 30 });

    vi.mocked(publish).mockResolvedValue(1);
    const timeoutService = makeService({ ghTimeoutMs: 20 });
    await expect(
      timeoutService.repoPullRequests('user-1', {
        repoFullName: 'owner/repo',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_GH_UNAVAILABLE' });
  });

  it('gh 详情映射/排序/截断标志与 result 归一', async () => {
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(GH_AUTH);
    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const command = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(command.requestId)}`,
        JSON.stringify({
          success: true,
          data: {
            ...prDetail,
            checkRuns: [
              { ...prDetail.checkRuns[0], summary: 'ok' },
              { ...prDetail.checkRuns[1], summary: 'failed' },
            ],
            checkRunsTruncated: true,
            reviewThreads: Array.from({ length: 100 }, (_, i) => ({
              id: `TH_${i}`,
              path: 'a.ts',
              line: i + 1,
              diffHunk: '@@',
              body: 'comment',
              isResolved: i % 2 === 0,
              isOutdated: false,
              comments: [],
            })),
          },
        }),
      );
      return 1;
    });
    const service = makeService();
    const detail = await service.repoPullRequestDetail('user-1', {
      repoFullName: 'owner/repo',
      number: 42,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
    expect(detail.source).toBe('GH_CLI');
    expect(detail.checkRuns[0]).toMatchObject({ id: '9001', conclusion: 'FAILURE' });
    expect(detail.checkRunsTruncated).toBe(true);
    expect(detail.reviewThreads).toHaveLength(100);
    expect(detail).not.toHaveProperty('commentsTruncated');
    const setCall = setCalls.find((call) => call.key.includes(':pr:42'));
    expect(setCall?.ttl).toBe(60);
  });
});

describe('GitHubTrackerService 工作目录发现 / 会话上下文 / 日志尾部', () => {
  it('workingDirectoryGitHubRepo 覆盖 App 命中（含离线）/ GH_CLI 在线 / 离线不可用 / 无法解析', async () => {
    const service = makeService();
    vi.mocked(resolveWorkingDirectoryContext).mockResolvedValue({
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      path: '/home/fake/project',
      online: true,
      unavailable: false,
      repoFullName: 'owner/repo',
    });
    vi.mocked(githubService.resolveRepoReadAuthorization).mockResolvedValue({
      accountId: 'acc-1',
      installationId: 123,
      managementUrl: 'https://github.com/settings/installations/123',
      repoFullName: 'owner/repo',
    });
    await expect(service.workingDirectoryGitHubRepo('user-1', 'ctrl-1', 'wd-1')).resolves.toEqual({
      repoFullName: 'owner/repo',
      source: 'GITHUB_APP',
      canBrowse: true,
      code: null,
    });

    vi.mocked(githubService.resolveRepoReadAuthorization).mockResolvedValue(null as never);
    await expect(service.workingDirectoryGitHubRepo('user-1', 'ctrl-1', 'wd-1')).resolves.toEqual({
      repoFullName: 'owner/repo',
      source: 'GH_CLI',
      canBrowse: true,
      code: null,
    });

    vi.mocked(resolveWorkingDirectoryContext).mockResolvedValue({
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      path: '/home/fake/project',
      online: false,
      unavailable: true,
      repoFullName: 'owner/repo',
    });
    await expect(service.workingDirectoryGitHubRepo('user-1', 'ctrl-1', 'wd-1')).resolves.toEqual({
      repoFullName: 'owner/repo',
      source: null,
      canBrowse: false,
      code: 'GITHUB_GH_UNAVAILABLE',
    });

    vi.mocked(resolveWorkingDirectoryContext).mockResolvedValue({
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      path: '/home/fake/project',
      online: true,
      unavailable: false,
      repoFullName: null,
    });
    await expect(service.workingDirectoryGitHubRepo('user-1', 'ctrl-1', 'wd-1')).resolves.toEqual({
      repoFullName: null,
      source: null,
      canBrowse: false,
      code: null,
    });
  });

  it('会话 PR 详情使用 session:{sessionId} gh 缓存键；最新详情复核强制绕过缓存且失败不覆盖', async () => {
    const sessionAuth = { ...GH_AUTH, contextKey: 'session:sess-1' };
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(sessionAuth);
    vi.mocked(githubService.fetchRepoPullRequestDetail).mockRejectedValue(new Error('unused'));
    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const command = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(command.requestId)}`,
        JSON.stringify({ success: true, data: prDetail }),
      );
      return 1;
    });
    const service = makeService();
    const normal = await service.repoPullRequestDetailForSession('user-1', {
      sessionId: 'sess-1',
      repoFullName: 'owner/repo',
      number: 42,
    });
    expect(normal.source).toBe('GH_CLI');
    const cacheKey = setCalls.find((call) => call.key.includes(':session:sess-1:'))!.key;
    expect(cacheKey).toMatch(
      /^github:tracker:gh:user-1:ctrl-1:session:sess-1:owner\/repo:pr:42$/,
    );
    expect(vi.mocked(resolveTrackerAuthorization).mock.calls[0][0]).toMatchObject({
      sessionId: 'sess-1',
    });

    vi.mocked(publish).mockClear();
    await service.getLatestPullRequestDetailForSession('user-1', {
      sessionId: 'sess-1',
      repoFullName: 'owner/repo',
      number: 42,
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(setCalls.filter((call) => call.key === cacheKey).length).toBe(2);
    const before = store.get(cacheKey)!;
    vi.mocked(publish).mockRejectedValueOnce(new Error('publish failed'));
    await expect(
      service.getLatestPullRequestDetailForSession('user-1', {
        sessionId: 'sess-1',
        repoFullName: 'owner/repo',
        number: 42,
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_GH_UNAVAILABLE' });
    expect(store.get(cacheKey)).toBe(before);
  });

  it('fetchCheckLogTailForSession App/gh 通道读取与失败降级 null', async () => {
    const service = makeService();
    vi.mocked(resolveTrackerAuthorization).mockResolvedValue(APP_AUTH);
    vi.mocked(githubService.fetchCheckRunJobLogTail).mockResolvedValue('tail');
    await expect(
      service.fetchCheckLogTailForSession('user-1', {
        sessionId: 'sess-1',
        repoFullName: 'owner/repo',
        checkRun: { id: '9001', url: 'https://github.com/owner/repo/actions/runs/77/job/123' },
      }),
    ).resolves.toBe('tail');

    vi.mocked(resolveTrackerAuthorization).mockResolvedValue({ ...GH_AUTH, contextKey: 'session:sess-1' });
    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const command = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(command.requestId)}`,
        JSON.stringify({ success: true, data: { text: 'gh tail', truncated: false, source: 'job_logs' } }),
      );
      return 1;
    });
    await expect(
      service.fetchCheckLogTailForSession('user-1', {
        sessionId: 'sess-1',
        repoFullName: 'owner/repo',
        checkRun: { id: '9001', url: 'https://github.com/owner/repo/actions/runs/77/job/123' },
      }),
    ).resolves.toBe('gh tail');
    const command = vi.mocked(publish).mock.calls[0][1] as Record<string, unknown>;
    expect(command).toMatchObject({
      type: 'github:tracker',
      action: 'check_log',
      checkRunId: '9001',
      jobId: '123',
      runId: '77',
    });

    vi.mocked(publish).mockImplementation(async (_channel, payload) => {
      const cmd = payload as Record<string, unknown>;
      store.set(
        `github:tracker:${String(cmd.requestId)}`,
        JSON.stringify({ success: false, code: 'GH_UNAVAILABLE' }),
      );
      return 1;
    });
    await expect(
      service.fetchCheckLogTailForSession('user-1', {
        sessionId: 'sess-1',
        repoFullName: 'owner/repo',
        checkRun: { id: '9001', url: null },
      }),
    ).resolves.toBeNull();
  });
});
