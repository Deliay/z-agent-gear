import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => ({
    set: vi.fn().mockResolvedValue('OK'),
  })),
}));

vi.mock('../../services/github.js', () => ({
  githubService: {
    getAccounts: vi.fn(),
    getAppUrl: vi.fn(),
    unbindAccount: vi.fn(),
    refreshInstallations: vi.fn(),
  },
}));

vi.mock('../../services/github-tracker-service.js', () => ({
  githubTrackerService: {
    workingDirectoryGitHubRepo: vi.fn(),
    repoIssues: vi.fn(),
    repoIssueDetail: vi.fn(),
    repoPullRequests: vi.fn(),
    repoPullRequestDetail: vi.fn(),
    repoLabels: vi.fn(),
  },
}));

import { githubService } from '../../services/github.js';
import { githubTrackerService } from '../../services/github-tracker-service.js';
import { GitHubTrackerError } from '../../services/github-tracker-errors.js';
import { githubResolvers } from './github.js';

const mockContext = {
  currentUser: { id: 'user1', username: 'testuser' },
};

const emptyContext = {
  currentUser: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GitHub Resolvers', () => {
  describe('Query.githubAppUrl', () => {
    it('should return app URL for authenticated user', async () => {
      vi.mocked(githubService.getAppUrl).mockResolvedValue({
        url: 'https://github.com/apps/test-app/installations/new?state=abc123',
        state: 'abc123',
      });

      const result = await githubResolvers.Query.githubAppUrl({}, {}, mockContext);

      expect(result).toEqual({
        url: expect.stringContaining('github.com/apps/'),
        state: expect.any(String),
      });
      expect(githubService.getAppUrl).toHaveBeenCalledWith('user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        githubResolvers.Query.githubAppUrl({}, {}, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Query.githubAccounts', () => {
    it('should return accounts for authenticated user', async () => {
      const mockAccounts = [
        {
          id: 'acc1',
          githubUserId: 12345,
          githubLogin: 'testuser',
          githubAvatarUrl: undefined,
          createdAt: '2026-01-01T00:00:00.000Z',
          installations: [],
        },
      ];
      vi.mocked(githubService.getAccounts).mockResolvedValue(mockAccounts);

      const result = await githubResolvers.Query.githubAccounts({}, {}, mockContext);

      expect(result).toEqual(mockAccounts);
      expect(githubService.getAccounts).toHaveBeenCalledWith('user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        githubResolvers.Query.githubAccounts({}, {}, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.unbindGitHubAccount', () => {
    it('should unbind account for authenticated user', async () => {
      vi.mocked(githubService.unbindAccount).mockResolvedValue(true);

      const result = await githubResolvers.Mutation.unbindGitHubAccount(
        {}, { accountId: 'acc1' }, mockContext,
      );

      expect(result).toBe(true);
      expect(githubService.unbindAccount).toHaveBeenCalledWith('user1', 'acc1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        githubResolvers.Mutation.unbindGitHubAccount({}, { accountId: 'acc1' }, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.refreshGitHubInstallations', () => {
    it('should refresh installations for authenticated user', async () => {
      const mockAccount = {
        id: 'acc1',
        githubUserId: 12345,
        githubLogin: 'testuser',
        githubAvatarUrl: undefined,
        createdAt: '2026-01-01T00:00:00.000Z',
        installations: [],
      };
      vi.mocked(githubService.refreshInstallations).mockResolvedValue(mockAccount);

      const result = await githubResolvers.Mutation.refreshGitHubInstallations(
        {}, { accountId: 'acc1' }, mockContext,
      );

      expect(result).toEqual(mockAccount);
      expect(githubService.refreshInstallations).toHaveBeenCalledWith('user1', 'acc1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        githubResolvers.Mutation.refreshGitHubInstallations({}, { accountId: 'acc1' }, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });
});

describe('GitHub Resolvers 错误透传（阻断-D）', () => {
  it('unbindGitHubAccount 业务错误包装为 GraphQLError 逐字透传', async () => {
    vi.mocked(githubService.unbindAccount).mockRejectedValue(new Error('workspace not found'));
    await expect(
      githubResolvers.Mutation.unbindGitHubAccount({}, { accountId: 'acc1' }, mockContext as never),
    ).rejects.toThrow('workspace not found');
  });

  it('refreshGitHubInstallations 只读错误包装为 GraphQLError 逐字透传', async () => {
    vi.mocked(githubService.refreshInstallations).mockRejectedValue(
      new Error('global workspace is read-only'),
    );
    await expect(
      githubResolvers.Mutation.refreshGitHubInstallations(
        {},
        { accountId: 'acc1' },
        mockContext as never,
      ),
    ).rejects.toThrow('global workspace is read-only');
  });
});

describe('GitHub Tracker Resolvers（Issue #892 / #515）', () => {
  it('未认证统一 Not authenticated', async () => {
    await expect(
      githubResolvers.Query.workingDirectoryGitHubRepo({}, { controllerId: 'c', workingDirectoryId: 'w' }, emptyContext as never),
    ).rejects.toThrow('Not authenticated');
    await expect(
      githubResolvers.Query.repoIssues({}, { repoFullName: 'owner/repo' }, emptyContext as never),
    ).rejects.toThrow('Not authenticated');
    await expect(
      githubResolvers.Query.repoPullRequestDetail({}, { repoFullName: 'owner/repo', number: 1 }, emptyContext as never),
    ).rejects.toThrow('Not authenticated');
    await expect(
      githubResolvers.Query.repoLabels({}, { repoFullName: 'owner/repo' }, emptyContext as never),
    ).rejects.toThrow('Not authenticated');
  });

  it('五个 Query 正确委托 Tracker 服务并返回读模型', async () => {
    const connection = { items: [], page: 1, perPage: 20, hasMore: false, source: 'GITHUB_APP', fetchedAt: 'x' };
    vi.mocked(githubTrackerService.workingDirectoryGitHubRepo).mockResolvedValue({
      repoFullName: 'owner/repo',
      source: 'GITHUB_APP',
      canBrowse: true,
      code: null,
    });
    vi.mocked(githubTrackerService.repoIssues).mockResolvedValue(connection as never);
    vi.mocked(githubTrackerService.repoIssueDetail).mockResolvedValue({ issue: { number: 1 } } as never);
    vi.mocked(githubTrackerService.repoPullRequests).mockResolvedValue({ ...connection, items: [] } as never);
    vi.mocked(githubTrackerService.repoPullRequestDetail).mockResolvedValue({ pullRequest: { number: 42 } } as never);
    const labelList = {
      items: [{ name: 'bug', color: 'd73a4a', description: 'Something is broken' }],
      source: 'GITHUB_APP',
      fetchedAt: '2026-12-20T00:00:00.000Z',
      truncated: false,
    };
    vi.mocked(githubTrackerService.repoLabels).mockResolvedValue(labelList as never);

    await expect(
      githubResolvers.Query.workingDirectoryGitHubRepo({}, { controllerId: 'c', workingDirectoryId: 'w' }, mockContext as never),
    ).resolves.toMatchObject({ repoFullName: 'owner/repo' });
    expect(githubTrackerService.workingDirectoryGitHubRepo).toHaveBeenCalledWith('user1', 'c', 'w');

    const issueArgs = {
      repoFullName: 'owner/repo',
      state: 'OPEN',
      labels: ['bug'],
      page: 1,
      perPage: 20,
      refresh: false,
      controllerId: 'c',
      workingDirectoryId: 'w',
    };
    await expect(githubResolvers.Query.repoIssues({}, issueArgs, mockContext as never)).resolves.toEqual(connection);
    expect(githubTrackerService.repoIssues).toHaveBeenCalledWith('user1', issueArgs);

    await githubResolvers.Query.repoIssueDetail({}, { repoFullName: 'owner/repo', number: 1, refresh: true }, mockContext as never);
    expect(githubTrackerService.repoIssueDetail).toHaveBeenCalledWith('user1', {
      repoFullName: 'owner/repo',
      number: 1,
      refresh: true,
    });

    await githubResolvers.Query.repoPullRequests(
      {},
      { repoFullName: 'owner/repo', state: 'CLOSED', page: 2, perPage: 10 },
      mockContext as never,
    );
    expect(githubTrackerService.repoPullRequests).toHaveBeenCalledWith('user1', {
      repoFullName: 'owner/repo',
      state: 'CLOSED',
      page: 2,
      perPage: 10,
    });

    await githubResolvers.Query.repoPullRequestDetail(
      {},
      { repoFullName: 'owner/repo', number: 42 },
      mockContext as never,
    );
    expect(githubTrackerService.repoPullRequestDetail).toHaveBeenCalledWith('user1', {
      repoFullName: 'owner/repo',
      number: 42,
    });

    const labelArgs = {
      repoFullName: 'owner/repo',
      refresh: true,
      controllerId: 'c',
      workingDirectoryId: 'w',
    };
    await expect(
      githubResolvers.Query.repoLabels({}, labelArgs, mockContext as never),
    ).resolves.toEqual(labelList);
    expect(githubTrackerService.repoLabels).toHaveBeenCalledWith('user1', labelArgs);
  });

  it('GitHubTrackerError 映射 GraphQLError extensions（code/managementUrl/retryAfterSeconds），未知错误遮蔽 internal error', async () => {
    vi.mocked(githubTrackerService.repoIssues).mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', undefined, {
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    );
    await expect(
      githubResolvers.Query.repoIssues({}, { repoFullName: 'owner/repo' }, mockContext as never),
    ).rejects.toMatchObject({
      message: 'github scope insufficient',
      extensions: {
        code: 'GITHUB_SCOPE_INSUFFICIENT',
        managementUrl: 'https://github.com/settings/installations/123',
      },
    });

    vi.mocked(githubTrackerService.repoPullRequests).mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_RATE_LIMITED', undefined, { retryAfterSeconds: 17 }),
    );
    await expect(
      githubResolvers.Query.repoPullRequests({}, { repoFullName: 'owner/repo' }, mockContext as never),
    ).rejects.toMatchObject({
      extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 17 },
    });

    vi.mocked(githubTrackerService.workingDirectoryGitHubRepo).mockRejectedValueOnce(
      new Error('Working directory not found'),
    );
    await expect(
      githubResolvers.Query.workingDirectoryGitHubRepo(
        {},
        { controllerId: 'c', workingDirectoryId: 'w' },
        mockContext as never,
      ),
    ).rejects.toThrow('Working directory not found');

    vi.mocked(githubTrackerService.repoIssueDetail).mockRejectedValueOnce(
      new Error('SECRET_SQL_CONNECTION_STRING leaked'),
    );
    await expect(
      githubResolvers.Query.repoIssueDetail({}, { repoFullName: 'owner/repo', number: 1 }, mockContext as never),
    ).rejects.toMatchObject({ message: 'internal error' });
  });

  it('repoLabels 透传 GitHubTrackerError extensions 且未知错误收敛 internal error', async () => {
    vi.mocked(githubTrackerService.repoLabels).mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', undefined, {
        managementUrl: 'https://github.com/organizations/octo-org/settings/installations/456',
      }),
    );
    await expect(
      githubResolvers.Query.repoLabels({}, { repoFullName: 'owner/repo' }, mockContext as never),
    ).rejects.toMatchObject({
      message: 'github scope insufficient',
      extensions: {
        code: 'GITHUB_SCOPE_INSUFFICIENT',
        managementUrl: 'https://github.com/organizations/octo-org/settings/installations/456',
      },
    });

    vi.mocked(githubTrackerService.repoLabels).mockRejectedValueOnce(
      new GitHubTrackerError('GITHUB_RATE_LIMITED', undefined, { retryAfterSeconds: 17 }),
    );
    await expect(
      githubResolvers.Query.repoLabels({}, { repoFullName: 'owner/repo' }, mockContext as never),
    ).rejects.toMatchObject({
      extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 17 },
    });

    vi.mocked(githubTrackerService.repoLabels).mockRejectedValueOnce(
      new Error('SECRET_TOKEN=abc'),
    );
    await expect(
      githubResolvers.Query.repoLabels({}, { repoFullName: 'owner/repo' }, mockContext as never),
    ).rejects.toMatchObject({ message: 'internal error' });
  });
});
