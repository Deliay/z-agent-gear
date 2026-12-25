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
