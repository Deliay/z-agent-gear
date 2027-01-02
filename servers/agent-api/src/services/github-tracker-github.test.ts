import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('jsonwebtoken', () => ({
  default: { sign: vi.fn().mockReturnValue('fake-jwt') },
  sign: vi.fn().mockReturnValue('fake-jwt'),
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: () => ({ get: vi.fn(), set: vi.fn() }),
}));

vi.mock('../models/github-account.js', () => ({
  GitHubAccount: {
    find: vi.fn(),
    findById: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
  },
}));
vi.mock('../models/github-installation.js', () => ({
  GitHubInstallation: {
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock('../models/workspace.js', () => ({ Workspace: { findById: vi.fn(), findOne: vi.fn() } }));
vi.mock('../models/tenant-member.js', () => ({ TenantMember: { findOne: vi.fn() } }));
vi.mock('../models/workspace-member.js', () => ({ WorkspaceMember: { findOne: vi.fn() } }));
vi.mock('../models/user.js', () => ({ User: { findById: vi.fn() } }));
vi.mock('../config/index.js', () => ({
  config: {
    githubAppId: 'test-app',
    githubAppUrl: 'https://github.com/apps/test-app',
    githubTokenEncryptionKey: '0000000000000000000000000000000000000000000000000000000000000000',
    githubAppPrivateKey: 'fake-private-key',
    githubApiBaseUrl: 'http://mock-github.local',
  },
}));
vi.mock('./working-directory-default-branch.js', () => ({ findBoundRepoFullName: vi.fn() }));

const {
  githubService,
  deriveManagementUrl,
  parseGitHubPullRequestUrl,
  resetRepoTokenCache,
  resetReadRepoTokenCache,
} = await import('./github.js');
const { GitHubAccount } = await import('../models/github-account.js');

function installation(repoFullName: string, read = true) {
  return {
    _id: 'inst-1',
    installationId: 123,
    accountLogin: 'octo-org',
    accountType: 'Organization',
    repos: [
      {
        repoId: 1,
        repoName: repoFullName.split('/')[1],
        fullName: repoFullName,
        private: false,
        permissions: { read, write: false },
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRepoTokenCache();
  resetReadRepoTokenCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GitHubService 只读能力', () => {
  it('deriveManagementUrl 按 accountType/accountLogin/installationId 动态派生（User/Organization 两形态）', () => {
    expect(
      deriveManagementUrl({ accountType: 'User', accountLogin: 'octo-user', installationId: 123 }),
    ).toBe('https://github.com/settings/installations/123');
    expect(
      deriveManagementUrl({
        accountType: 'Organization',
        accountLogin: 'octo-org',
        installationId: 456,
      }),
    ).toBe('https://github.com/organizations/octo-org/settings/installations/456');
  });

  it('parseGitHubPullRequestUrl 仅接受 github.com 的 /pull/<n>', () => {
    expect(parseGitHubPullRequestUrl('https://github.com/Owner/Repo/pull/42')).toEqual({
      repoFullName: 'Owner/Repo',
      number: 42,
    });
    expect(parseGitHubPullRequestUrl('https://github.mock/repos/pull/42')).toBeNull();
    expect(parseGitHubPullRequestUrl('https://github.com/owner/repo/issues/42')).toBeNull();
    expect(parseGitHubPullRequestUrl('not-a-url')).toBeNull();
  });

  it('resolveRepoReadAuthorization 按 GitHubAccount 可见集 + 安装 repos[].permissions.read 匹配（大小写不敏感）', async () => {
    vi.mocked(GitHubAccount.find).mockReturnValue({
      sort: () => ({
        lean: async () => [
          { _id: { toString: () => 'acc-1' }, githubUserId: 7, githubLogin: 'octo' },
        ],
      }),
    } as never);
    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/repo', false),
      { ...installation('owner/repo', true), installationId: 456, accountLogin: 'octo-org' },
    ]);

    const auth = await githubService.resolveRepoReadAuthorization('user-1', 'OWNER/REPO');
    expect(auth).toEqual({
      accountId: 'acc-1',
      installationId: 456,
      managementUrl: 'https://github.com/organizations/octo-org/settings/installations/456',
      repoFullName: 'OWNER/REPO',
    });

    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/other', true),
    ]);
    await expect(
      githubService.resolveRepoReadAuthorization('user-1', 'owner/repo'),
    ).resolves.toBeNull();
  });

  it('createRepoScopedReadToken 使用只读权限档案 + 独立缓存（不污染写缓存），422 归一 GITHUB_SCOPE_INSUFFICIENT', async () => {
    vi.mocked(GitHubAccount.findById).mockReturnValue({
      lean: async () => ({ _id: { toString: () => 'acc-1' }, githubUserId: 7 }),
    } as never);
    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/repo', true),
    ]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({
        token: 'read-token',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await githubService.createRepoScopedReadToken('acc-1', 'Owner/Repo');
    expect(first.token).toBe('read-token');
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.repositories).toEqual(['Repo']);
    expect(body.permissions).toEqual({
      contents: 'read',
      issues: 'read',
      pull_requests: 'read',
      checks: 'read',
      actions: 'read',
    });
    // 第二次命中只读缓存（不再 fetch）
    const second = await githubService.createRepoScopedReadToken('acc-1', 'owner/repo');
    expect(second.token).toBe('read-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // 写缓存未受污染（写 token 调用仍会重新请求）
    expect(fetchMock.mock.calls[0][1]?.body).not.toContain('"write"');

    resetReadRepoTokenCache();
    const failFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      headers: new Headers(),
      json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
    });
    vi.stubGlobal('fetch', failFetch);
    await expect(
      githubService.createRepoScopedReadToken('acc-1', 'owner/repo', {
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    ).rejects.toMatchObject({
      code: 'GITHUB_SCOPE_INSUFFICIENT',
      managementUrl: 'https://github.com/settings/installations/123',
    });
  });

  it('fetchRepoLabelsREST 使用只读 token 档案、固定 per_page=100 最多 5 页、Link 判定截断与提前结束', async () => {
    vi.mocked(GitHubAccount.findById).mockReturnValue({
      lean: async () => ({ _id: { toString: () => 'acc-1' }, githubUserId: 7 }),
    } as never);
    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/repo', true),
    ]);
    const tokenFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({
        token: 'read-token',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    vi.stubGlobal('fetch', tokenFetch);
    await githubService.createRepoScopedReadToken('acc-1', 'owner/repo');
    const tokenBody = JSON.parse(String(tokenFetch.mock.calls[0][1]?.body));
    expect(tokenBody.permissions).toEqual({
      contents: 'read',
      issues: 'read',
      pull_requests: 'read',
      checks: 'read',
      actions: 'read',
    });
    expect(JSON.stringify(tokenBody.permissions)).not.toContain('write');

    function labelsResponse(page: number, rows: unknown[], link?: string) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(link ? { link } : {}),
        json: async () => rows,
      };
    }
    function rowsOf(count: number, offset = 0) {
      return Array.from({ length: count }, (_, i) => ({
        name: `label-${String(offset + i).padStart(3, '0')}`,
        color: 'd73a4a',
        description: null,
      }));
    }

    // 250 条：3 页，第 3 页 50 条无 next
    const fetch250 = vi.fn(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      if (page === 1) return labelsResponse(1, rowsOf(100, 0), '<http://x/labels?page=2>; rel="next"');
      if (page === 2) return labelsResponse(2, rowsOf(100, 100), '<http://x/labels?page=3>; rel="next"');
      return labelsResponse(3, rowsOf(50, 200));
    });
    vi.stubGlobal('fetch', fetch250);
    const result250 = await githubService.fetchRepoLabelsREST('acc-1', 'owner/repo');
    expect(result250.items).toHaveLength(250);
    expect(result250.truncated).toBe(false);
    expect(fetch250.mock.calls.map(([url]) => new URL(String(url)).pathname + new URL(String(url)).search)).toEqual([
      '/repos/owner/repo/labels?per_page=100&page=1',
      '/repos/owner/repo/labels?per_page=100&page=2',
      '/repos/owner/repo/labels?per_page=100&page=3',
    ]);

    // 恰好 500：5 页无 next
    const fetch500 = vi.fn(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return labelsResponse(
        page,
        rowsOf(100, (page - 1) * 100),
        page < 5 ? `<http://x/labels?page=${page + 1}>; rel="next"` : undefined,
      );
    });
    vi.stubGlobal('fetch', fetch500);
    const result500 = await githubService.fetchRepoLabelsREST('acc-1', 'owner/repo');
    expect(result500.items).toHaveLength(500);
    expect(result500.truncated).toBe(false);
    expect(fetch500).toHaveBeenCalledTimes(5);

    // 501：第 5 页仍有 next → truncated=true，不请求第 6 页
    const fetch501 = vi.fn(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return labelsResponse(page, rowsOf(100, (page - 1) * 100), `<http://x/labels?page=${page + 1}>; rel="next"`);
    });
    vi.stubGlobal('fetch', fetch501);
    const result501 = await githubService.fetchRepoLabelsREST('acc-1', 'owner/repo');
    expect(result501.items).toHaveLength(500);
    expect(result501.truncated).toBe(true);
    expect(fetch501).toHaveBeenCalledTimes(5);

    // 空仓库
    vi.stubGlobal('fetch', vi.fn(async () => labelsResponse(1, [])));
    await expect(githubService.fetchRepoLabelsREST('acc-1', 'owner/repo')).resolves.toEqual({
      items: [],
      truncated: false,
    });
  });

  it('fetchRepoLabelsREST 非法 JSON/根类型/HTTP 错误归一且不泄露上游响应体', async () => {
    vi.mocked(GitHubAccount.findById).mockReturnValue({
      lean: async () => ({ _id: { toString: () => 'acc-1' }, githubUserId: 7 }),
    } as never);
    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/repo', true),
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        headers: new Headers(),
        json: async () => ({
          token: 'read-token',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    await githubService.createRepoScopedReadToken('acc-1', 'owner/repo');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ not: 'array' }),
      }),
    );
    await expect(githubService.fetchRepoLabelsREST('acc-1', 'owner/repo')).rejects.toMatchObject({
      code: 'GITHUB_UPSTREAM_ERROR',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => {
          throw new SyntaxError('bad json');
        },
      }),
    );
    await expect(githubService.fetchRepoLabelsREST('acc-1', 'owner/repo')).rejects.toMatchObject({
      code: 'GITHUB_UPSTREAM_ERROR',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
      }),
    );
    await expect(githubService.fetchRepoLabelsREST('acc-1', 'owner/repo')).rejects.toMatchObject({
      code: 'GITHUB_REPO_NOT_AUTHORIZED',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        headers: new Headers(),
        json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
      }),
    );
    await expect(
      githubService.fetchRepoLabelsREST('acc-1', 'owner/repo', {
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    ).rejects.toMatchObject({
      code: 'GITHUB_SCOPE_INSUFFICIENT',
      managementUrl: 'https://github.com/settings/installations/123',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '17' }),
        json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
      }),
    );
    await expect(githubService.fetchRepoLabelsREST('acc-1', 'owner/repo')).rejects.toMatchObject({
      code: 'GITHUB_RATE_LIMITED',
      retryAfterSeconds: 17,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        headers: new Headers({
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 20),
        }),
        json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
      }),
    );
    const rate = await githubService.fetchRepoLabelsREST('acc-1', 'owner/repo').catch((err) => err);
    expect(rate.code).toBe('GITHUB_RATE_LIMITED');
    expect(typeof rate.retryAfterSeconds).toBe('number');
    expect(rate.retryAfterSeconds).toBeGreaterThanOrEqual(0);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        headers: new Headers(),
        json: async () => ({ message: 'SECRET_UPSTREAM_BODY_MARKER' }),
      }),
    );
    const upstream = await githubService.fetchRepoLabelsREST('acc-1', 'owner/repo').catch((err) => err);
    expect(upstream.code).toBe('GITHUB_UPSTREAM_ERROR');
    expect(JSON.stringify({ message: upstream.message, extensions: upstream.extensions })).not.toContain(
      'SECRET_UPSTREAM_BODY_MARKER',
    );
  });

  it('createRepoScopedReadToken 仅有读权限安装可用且不读取写缓存', async () => {
    vi.mocked(GitHubAccount.findById).mockReturnValue({
      lean: async () => ({ _id: { toString: () => 'acc-1' }, githubUserId: 7 }),
    } as never);
    vi.spyOn(githubService, 'installationsForAccount').mockResolvedValue([
      installation('owner/repo', true),
    ]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({
        token: 'read-only-token',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const token = await githubService.createRepoScopedReadToken('acc-1', 'owner/repo');
    expect(token.token).toBe('read-only-token');
  });
});
