import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GraphQLError } from 'graphql';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { InMemoryCache } from '@apollo/client';
import { MockedProvider } from '@apollo/client/testing/react';
import type { MockLink } from '@apollo/client/testing';
import GitChangesPanel, { type GitStatusData } from '../GitChangesPanel';
import { SESSION_CHECKPOINTS, SESSION_GIT_DIFF, SESSION_PULL_REQUEST } from '../../../../graphql/queries';
import { REPO_PULL_REQUEST_DETAIL } from '../../../../graphql/github-tracker';
import {
  COMMIT_SESSION_CHANGES,
  CREATE_SESSION_PULL_REQUEST,
  GENERATE_SESSION_COMMIT_MESSAGE,
  PUSH_SESSION_BRANCH,
  STAGE_SESSION_GIT_FILES,
} from '../../../../graphql/mutations';

type Entry = GitStatusData['staged'][number];

const file = (path: string, changeType: Entry['changeType'] = 'modified', additions = 1, deletions = 1): Entry => ({
  path,
  oldPath: null,
  changeType,
  binary: false,
  additions,
  deletions,
});

const status: GitStatusData = {
  isGitRepo: true,
  currentBranch: 'feature/x',
  baseBranch: 'main',
  ahead: 1,
  behind: 0,
  staged: [file('src/a.ts')],
  unstaged: [file('src/a.ts')],
  untracked: [file('src/new.ts', 'untracked', 3, 0)],
  totalCount: 2,
};

const emptyStatus: GitStatusData = { ...status, staged: [], unstaged: [], untracked: [], totalCount: 0 };

const stagedOnlyStatus: GitStatusData = {
  ...status,
  staged: [file('src/a.ts')],
  unstaged: [],
  untracked: [file('src/new.ts', 'untracked', 3, 0)],
};

/** Apollo MockedProvider 默认 addTypename：mutation 回执需带 __typename 才能保留嵌套字段 */
function mockStatus(value: GitStatusData) {
  return {
    __typename: 'SessionGitStatus',
    ...value,
    staged: value.staged.map((entry) => ({ __typename: 'GitFileEntry', ...entry })),
    unstaged: value.unstaged.map((entry) => ({ __typename: 'GitFileEntry', ...entry })),
    untracked: value.untracked.map((entry) => ({ __typename: 'GitFileEntry', ...entry })),
  };
}

function patchResult(path: string, text: string) {
  return {
    sessionGitDiff: {
      __typename: 'SessionGitDiff',
      scope: 'WORKING_TREE',
      baseBranch: null,
      fromRef: null,
      toRef: null,
      filePath: path,
      patch: `@@ -1,1 +1,1 @@\n-old\n+${text}`,
      truncated: false,
      sizeBytes: 20,
      generatedAt: '2026-12-09T00:00:00.000Z',
      files: [file(path)],
    },
  };
}

function baseMocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: SESSION_PULL_REQUEST, variables: { sessionId: 's1' } },
      result: { data: { sessionPullRequest: null } },
    },
    {
      request: { query: SESSION_GIT_DIFF, variables: { sessionId: 's1', scope: 'WORKING_TREE', filePath: 'src/a.ts', staged: true, baseBranch: null, fromCheckpointId: null, toCheckpointId: null } },
      result: { data: patchResult('src/a.ts', 'staged-content') },
    },
    {
      request: { query: SESSION_GIT_DIFF, variables: { sessionId: 's1', scope: 'WORKING_TREE', filePath: 'src/a.ts', staged: false, baseBranch: null, fromCheckpointId: null, toCheckpointId: null } },
      result: { data: patchResult('src/a.ts', 'unstaged-content') },
    },
    {
      request: { query: SESSION_GIT_DIFF, variables: { sessionId: 's1', scope: 'VS_BASE', filePath: null, staged: null, baseBranch: 'main', fromCheckpointId: null, toCheckpointId: null } },
      result: {
        data: {
          sessionGitDiff: {
            ...patchResult('src/base.ts', 'base').sessionGitDiff,
            scope: 'VS_BASE',
            baseBranch: 'main',
            filePath: null,
            patch: null,
            files: [file('src/base.ts', 'added', 5, 0)],
          },
        },
      },
    },
    {
      request: { query: SESSION_GIT_DIFF, variables: { sessionId: 's1', scope: 'VS_BASE', filePath: 'src/base.ts', staged: null, baseBranch: 'main', fromCheckpointId: null, toCheckpointId: null } },
      result: {
        data: {
          sessionGitDiff: {
            ...patchResult('src/base.ts', 'base-content').sessionGitDiff,
            scope: 'VS_BASE',
            baseBranch: 'main',
            filePath: 'src/base.ts',
            patch: '@@ -0,0 +1,1 @@\n+base-content',
            files: [file('src/base.ts', 'added', 5, 0)],
          },
        },
      },
    },
  ];
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof GitChangesPanel>> = {}, mocks: MockLink.MockedResponse[] = baseMocks()) {
  return render(
    <MockedProvider mocks={mocks}>
      <GitChangesPanel sessionId="s1" status={status} {...overrides} />
    </MockedProvider>,
  );
}

describe('GitChangesPanel（T-GDCW4）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('未提交变更维度按已暂存/未暂存/未跟踪分组展示', async () => {
    renderPanel();
    expect(await screen.findByTestId('git-group-staged')).toBeInTheDocument();
    expect(screen.getByTestId('git-group-unstaged')).toBeInTheDocument();
    expect(screen.getByTestId('git-group-untracked')).toBeInTheDocument();
    expect(screen.getByTestId('git-current-branch').textContent).toContain('feature/x');
  });

  it('MM 文件双分组：点击暂存组按 staged=true 查看，未暂存组按 staged=false 查看', async () => {
    renderPanel();

    fireEvent.click(await screen.findByTestId('git-file-staged-src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-diff-content').textContent).toContain('staged-content');
    });

    fireEvent.click(screen.getByTestId('git-file-unstaged-src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-diff-content').textContent).toContain('unstaged-content');
    });
  });

  it('维度切换到对比基准分支后展示累计变更文件', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('radio', { name: '对比基准分支' }));

    expect(await screen.findByText('src/base.ts')).toBeInTheDocument();
    expect(screen.getByTestId('git-group-changes')).toBeInTheDocument();
  });

  it('勾选暂存触发 Mutation 并按返回状态原子刷新分组', async () => {
    const mocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        request: { query: STAGE_SESSION_GIT_FILES, variables: { sessionId: 's1', paths: ['src/a.ts'], staged: true } },
        result: { data: { stageSessionGitFiles: { success: true, status: mockStatus(stagedOnlyStatus), code: null, error: null } } },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(await screen.findByLabelText('暂存 src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-group-unstaged').textContent).not.toContain('src/a.ts');
    });
  });

  it('AI 生成填入提交说明且保留可编辑', async () => {
    const mocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        request: { query: GENERATE_SESSION_COMMIT_MESSAGE, variables: { sessionId: 's1', scope: 'WORKING_TREE' } },
        result: { data: { generateSessionCommitMessage: { message: 'feat: 生成说明', model: 'gpt-test', truncatedInput: false } } },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(await screen.findByTestId('git-generate-message'));
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-message')).toHaveValue('feat: 生成说明');
    });
  });

  it('提交成功后清空输入并按返回状态刷新清单', async () => {
    const mocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        request: { query: COMMIT_SESSION_CHANGES, variables: { sessionId: 's1', message: 'feat: test', stageAll: true } },
        result: {
          data: {
            commitSessionChanges: { success: true, commitSha: 'abcdef1234567', status: mockStatus(emptyStatus), code: null, error: null },
          },
        },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.change(await screen.findByTestId('git-commit-message'), { target: { value: 'feat: test' } });
    fireEvent.click(screen.getByTestId('git-commit'));
    expect(await screen.findByTestId('git-empty')).toBeInTheDocument();
    expect(screen.getByTestId('git-commit-message')).toHaveValue('');
  });

  it('推送成功提示；推送失败展示错误码文案', async () => {
    const okMocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        request: { query: PUSH_SESSION_BRANCH, variables: { sessionId: 's1' } },
        result: { data: { pushSessionBranch: { success: true, branch: 'feature/x', remote: 'origin', ahead: 0, behind: 0, code: null, error: null } } },
      },
    ];
    const { unmount } = renderPanel({}, okMocks);
    fireEvent.click(await screen.findByTestId('git-push'));
    await waitFor(() => expect(screen.queryByTestId('git-inline-error')).not.toBeInTheDocument());
    unmount();

    const failMocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        request: { query: PUSH_SESSION_BRANCH, variables: { sessionId: 's1' } },
        result: {
          data: {
            pushSessionBranch: {
              success: false,
              branch: 'feature/x',
              remote: 'origin',
              ahead: 1,
              behind: 1,
              code: 'PUSH_REJECTED_NON_FAST_FORWARD',
              error: null,
            },
          },
        },
      },
    ];
    renderPanel({}, failMocks);
    fireEvent.click(await screen.findByTestId('git-push'));
    expect(await screen.findByTestId('git-inline-error')).toHaveTextContent('远端有新提交，请先拉取整合后重试');
  });

  it('创建 PR 成功后交付栏切换为「查看 PR #编号」外链', async () => {
    const pr = {
      __typename: 'SessionPullRequest',
      number: 42,
      url: 'https://github.com/o/r/pull/42',
      title: 'feat: test',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feature/x',
      source: 'github_app',
    };
    const newDetail = prDetailData();
    newDetail.pullRequest = { ...newDetail.pullRequest, number: 42, title: 'feat: test', url: pr.url };
    const mocks: MockLink.MockedResponse[] = [
      ...baseMocks(),
      {
        ...prDetailRequest(42),
        result: { data: { repoPullRequestDetail: newDetail } },
      },
      {
        request: {
          query: CREATE_SESSION_PULL_REQUEST,
          variables: { sessionId: 's1', title: 'feat: test', body: null, baseBranch: 'main', draft: false },
        },
        result: { data: { createSessionPullRequest: { success: true, created: true, pullRequest: pr, code: null, error: null } } },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(await screen.findByTestId('git-create-pr'));
    fireEvent.change(await screen.findByTestId('create-pr-title'), { target: { value: 'feat: test' } });
    fireEvent.click(screen.getByTestId('create-pr-submit'));

    const link = await screen.findByTestId('git-view-pr');
    expect(link.textContent).toContain('查看 PR #42');
    expect(link.getAttribute('href')).toBe(pr.url);
    expect(await screen.findByTestId('git-pr-ci-summary')).toHaveTextContent('CI：2 通过 · 1 失败 · 1 进行中');
  });

  it('只读会话禁用写操作并提示原因，仍可查看差异', async () => {
    renderPanel({ readOnly: true });

    expect(await screen.findByTestId('git-readonly-notice')).toHaveTextContent('仅可查看变更');
    expect(screen.getByTestId('git-commit')).toBeDisabled();
    expect(screen.getByTestId('git-push')).toBeDisabled();
    expect(screen.getByTestId('git-generate-message')).toBeDisabled();
    expect(screen.getByTestId('git-create-pr')).toBeDisabled();
    expect(screen.getByLabelText('暂存 src/a.ts')).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(screen.getByTestId('git-file-unstaged-src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-diff-content').textContent).toContain('unstaged-content');
    });
  });

  it('非 Git 会话展示空态并禁用写操作', async () => {
    renderPanel({ status: { ...status, isGitRepo: false, staged: [], unstaged: [], untracked: [], totalCount: 0 } });
    expect(await screen.findByTestId('git-not-a-repo')).toHaveTextContent('当前会话不在 Git 仓库中');
    expect(screen.getByTestId('git-create-pr')).toBeDisabled();
  });
});

function pullRequest(state: 'open' | 'closed' | 'merged', number = 9) {
  return {
    __typename: 'SessionPullRequest',
    number,
    url: `https://github.com/o/r/pull/${number}`,
    title: 'feat: x',
    state,
    draft: false,
    baseBranch: 'main',
    headBranch: 'feature/x',
    source: 'github_app',
  };
}

function prDetailRequest(number: number, refresh = false, extra: Record<string, unknown> = {}) {
  return {
    request: {
      query: REPO_PULL_REQUEST_DETAIL,
      variables: { repoFullName: 'o/r', number, refresh, ...extra },
    },
  };
}

function prDetailData(overrides: Record<string, unknown> = {}) {
  return {
    __typename: 'RepoPullRequestDetail',
    repoFullName: 'o/r',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'PR body',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    commits: 1,
    reviewThreadsTruncated: false,
    checkRunsTruncated: false,
    pullRequest: {
      __typename: 'RepoPullRequestSummary',
      id: 'pr-1',
      repoFullName: 'o/r',
      number: 9,
      title: 'feat: x',
      state: 'OPEN',
      draft: false,
      authorLogin: 'alice',
      authorAvatarUrl: null,
      headBranch: 'feature/x',
      baseBranch: 'main',
      createdAt: '2026-12-23T01:00:00.000Z',
      updatedAt: '2026-12-24T01:00:00.000Z',
      url: 'https://github.com/o/r/pull/9',
    },
    comments: [],
    reviewThreads: [
      { __typename: 'RepoReviewThread', id: 'thread-open', path: 'src/a.ts', line: 1, side: 'RIGHT', diffHunk: 'hunk', body: '修复', authorLogin: 'bob', isResolved: false, isOutdated: false, url: null, comments: [] },
      { __typename: 'RepoReviewThread', id: 'thread-resolved', path: 'src/a.ts', line: 2, side: 'RIGHT', diffHunk: 'hunk', body: '已解决', authorLogin: 'bob', isResolved: true, isOutdated: false, url: null, comments: [] },
    ],
    checkRuns: [
      { __typename: 'RepoCheckRun', id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { __typename: 'RepoCheckRun', id: 'ok2', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { __typename: 'RepoCheckRun', id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { __typename: 'RepoCheckRun', id: 'run', name: 'e2e', status: 'IN_PROGRESS', conclusion: null, summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ],
    ...overrides,
  };
}

function withPullRequest(state: 'open' | 'closed' | 'merged'): MockLink.MockedResponse[] {
  const [prMock, ...rest] = baseMocks();
  return [
    { ...prMock, result: { data: { sessionPullRequest: pullRequest(state) } } },
    {
      ...prDetailRequest(9),
      result: { data: { repoPullRequestDetail: prDetailData() } },
    },
    ...rest,
  ];
}

describe('GitChangesPanel 返工闭环（PR 三态 / 选中侧 / 快照 / 草稿）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('仅 open PR 展示「查看 PR」；closed PR 保留创建入口并附历史链接', async () => {
    renderPanel({}, withPullRequest('closed'));
    expect(await screen.findByTestId('git-history-pr')).toHaveTextContent('已关闭 PR #9');
    expect(screen.getByTestId('git-create-pr')).not.toBeDisabled();
    expect(screen.queryByTestId('git-view-pr')).not.toBeInTheDocument();
  });

  it('merged PR 同样不阻断创建', async () => {
    renderPanel({}, withPullRequest('merged'));
    expect(await screen.findByTestId('git-history-pr')).toHaveTextContent('已合并 PR #9');
    expect(screen.getByTestId('git-create-pr')).not.toBeDisabled();
  });

  it('open PR 展示「查看 PR #编号」且不再重复创建；展示 CI/未解决汇总并可打开 PR 详情', async () => {
    const onOpenPrDetails = vi.fn();
    renderPanel({ onOpenPrDetails }, withPullRequest('open'));
    expect(await screen.findByTestId('git-view-pr')).toHaveTextContent('查看 PR #9');
    expect(screen.queryByTestId('git-create-pr')).not.toBeInTheDocument();
    expect(await screen.findByTestId('git-pr-ci-summary')).toHaveTextContent('CI：2 通过 · 1 失败 · 1 进行中');
    expect(screen.getByTestId('git-pr-review-summary')).toHaveTextContent('未解决评论：1');
    fireEvent.click(screen.getByTestId('git-open-pr-details'));
    expect(onOpenPrDetails).toHaveBeenCalledTimes(1);
  });

  it('已有 closed PR 后再创建新 PR：强制刷新汇总为最新 PR 数据（不展示旧 PR 汇总）', async () => {
    const newDetail = prDetailData();
    newDetail.pullRequest = {
      ...newDetail.pullRequest,
      number: 10,
      title: 'feat: new PR',
      url: 'https://github.com/o/r/pull/10',
    };
    newDetail.checkRuns = [
      { __typename: 'RepoCheckRun', id: 'new-ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ];
    newDetail.reviewThreads = [];
    const openPr10 = {
      __typename: 'SessionPullRequest',
      number: 10,
      url: 'https://github.com/o/r/pull/10',
      title: 'feat: new PR',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feature/x',
      source: 'github_app',
    };
    const [prMock, ...rest] = baseMocks();
    const mocks: MockLink.MockedResponse[] = [
      { ...prMock, result: { data: { sessionPullRequest: pullRequest('closed', 9) } } },
      {
        ...prDetailRequest(9),
        result: { data: { repoPullRequestDetail: prDetailData() } },
      },
      {
        ...prDetailRequest(10, true),
        result: { data: { repoPullRequestDetail: newDetail } },
      },
      {
        ...prDetailRequest(10, false),
        result: { data: { repoPullRequestDetail: newDetail } },
      },
      {
        request: {
          query: CREATE_SESSION_PULL_REQUEST,
          variables: { sessionId: 's1', title: 'feat: new PR', body: null, baseBranch: 'main', draft: false },
        },
        result: { data: { createSessionPullRequest: { success: true, created: true, pullRequest: openPr10, code: null, error: null } } },
      },
      ...rest,
    ];
    renderPanel({}, mocks);

    expect(await screen.findByTestId('git-history-pr')).toHaveTextContent('已关闭 PR #9');
    expect(await screen.findByTestId('git-pr-ci-summary')).toHaveTextContent('CI：2 通过 · 1 失败 · 1 进行中')
    expect(screen.getByTestId('git-pr-review-summary')).toHaveTextContent('未解决评论：1')

    fireEvent.click(screen.getByTestId('git-create-pr'));
    fireEvent.change(await screen.findByTestId('create-pr-title'), { target: { value: 'feat: new PR' } });
    fireEvent.click(screen.getByTestId('create-pr-submit'))

    expect(await screen.findByTestId('git-view-pr')).toHaveTextContent('查看 PR #10')
    await waitFor(() => {
      expect(screen.getByTestId('git-pr-ci-summary')).toHaveTextContent('CI：1 通过 · 0 失败 · 0 进行中')
    })
    expect(screen.getByTestId('git-pr-review-summary')).toHaveTextContent('未解决评论：0')
  })

  it('无 PR 时不请求 PR 详情也不渲染汇总区，保留创建 PR 入口', async () => {
    renderPanel();
    expect(await screen.findByTestId('git-create-pr')).toBeInTheDocument();
    expect(screen.queryByTestId('git-pr-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('git-open-pr-details')).not.toBeInTheDocument();
  });

  it('PR 详情汇总加载失败展示内联错误且不阻塞 Git 面板其余区域；非权限错误不显示授权链接', async () => {
    const [prMock, ...rest] = baseMocks();
    const managementUrlFallback = 'https://github.com/settings/installations/123';
    renderPanel(
      { managementUrlFallback },
      [
        { ...prMock, result: { data: { sessionPullRequest: pullRequest('open') } } },
        {
          ...prDetailRequest(9),
          error: new GraphQLError('rate limited', { extensions: { code: 'GITHUB_RATE_LIMITED' } }),
        },
        ...rest,
      ],
    );
    expect(await screen.findByTestId('git-pr-summary-error')).toHaveTextContent('CI 与 Review 汇总加载失败');
    expect(screen.queryByTestId('git-pr-summary-management-link')).toBeNull();
    expect(screen.getByTestId('git-view-pr')).toHaveTextContent('查看 PR #9');
    expect(screen.getByTestId('git-refresh')).toBeInTheDocument();
    expect(screen.getByTestId('git-open-pr-details')).toBeInTheDocument();
  });

  it('PR 详情已有缓存汇总 + 查询级 error 时同时展示旧摘要、错误文案与授权入口，不卸载其余面板', async () => {
    const [prMock, ...rest] = baseMocks();
    const fallback = 'https://github.com/settings/installations/123';
    const cache = new InMemoryCache();
    cache.writeQuery({
      query: REPO_PULL_REQUEST_DETAIL,
      variables: { repoFullName: 'o/r', number: 9, refresh: false },
      data: { repoPullRequestDetail: prDetailData() },
    });
    render(
      <MockedProvider
        cache={cache}
        mocks={[
          { ...prMock, result: { data: { sessionPullRequest: pullRequest('open') } } },
          {
            ...prDetailRequest(9),
            error: new GraphQLError('forbidden', {
              extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT' },
            }),
          },
          ...rest,
        ]}
      >
        <GitChangesPanel sessionId="s1" status={status} managementUrlFallback={fallback} />
      </MockedProvider>,
    );
    expect(await screen.findByTestId('git-pr-ci-summary')).toHaveTextContent('CI：2 通过 · 1 失败 · 1 进行中');
    expect(screen.getByTestId('git-pr-review-summary')).toHaveTextContent('未解决评论：1');
    const error = await screen.findByTestId('git-pr-summary-error');
    expect(error).toHaveTextContent('CI 与 Review 汇总加载失败');
    expect(error).toHaveTextContent('GitHub 授权权限不足');
    const link = screen.getByTestId('git-pr-summary-management-link');
    expect(link).toHaveAttribute('href', fallback);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByTestId('git-pr-summary-retry')).toBeInTheDocument();
    expect(screen.getByTestId('git-open-pr-details')).toBeInTheDocument();
    expect(screen.getByTestId('git-refresh')).toBeInTheDocument();
    expect(screen.getByTestId('git-group-staged')).toBeInTheDocument();
  });

  it('PR 详情汇总权限不足时展示授权更新链接（优先 extensions.managementUrl，缺失用兜底）', async () => {
    const fallback = 'https://github.com/settings/installations/123';
    const [prMock, ...rest] = baseMocks();
    const first = renderPanel(
      { managementUrlFallback: fallback },
      [
        { ...prMock, result: { data: { sessionPullRequest: pullRequest('open') } } },
        {
          ...prDetailRequest(9),
          error: new GraphQLError('forbidden', {
            extensions: {
              code: 'GITHUB_SCOPE_INSUFFICIENT',
              managementUrl: 'https://github.com/settings/installations/ext',
            },
          }),
        },
        ...rest,
      ],
    );
    const link = await screen.findByTestId('git-pr-summary-management-link');
    expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/ext');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    first.unmount();

    renderPanel(
      { managementUrlFallback: fallback },
      [
        { ...prMock, result: { data: { sessionPullRequest: pullRequest('open') } } },
        {
          ...prDetailRequest(9),
          error: new GraphQLError('forbidden', {
            extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT' },
          }),
        },
        ...rest,
      ],
    );
    const fallbackLink = await screen.findByTestId('git-pr-summary-management-link');
    expect(fallbackLink).toHaveAttribute('href', fallback);
  });

  it('PR 汇总错误重试携带 refresh:true 强制穿透服务端缓存', async () => {
    const [prMock, ...rest] = baseMocks();
    renderPanel(
      {},
      [
        { ...prMock, result: { data: { sessionPullRequest: pullRequest('open') } } },
        {
          ...prDetailRequest(9),
          error: new GraphQLError('upstream', { extensions: { code: 'GITHUB_UPSTREAM_ERROR' } }),
        },
        {
          ...prDetailRequest(9, true),
          result: { data: { repoPullRequestDetail: prDetailData() } },
        },
        ...rest,
      ],
    );
    const error = await screen.findByTestId('git-pr-summary-error');
    expect(error).toHaveTextContent('GitHub 请求失败，请稍后重试');
    fireEvent.click(screen.getByTestId('git-pr-summary-retry'));
    expect(await screen.findByTestId('git-pr-ci-summary')).toHaveTextContent('CI：2 通过 · 1 失败 · 1 进行中');
  });

  it('MM 文件：选中未暂存侧暂存后自动切到已暂存侧并展示已暂存差异', async () => {
    const mocks = [
      ...baseMocks(),
      {
        request: { query: STAGE_SESSION_GIT_FILES, variables: { sessionId: 's1', paths: ['src/a.ts'], staged: true } },
        result: { data: { stageSessionGitFiles: { success: true, status: mockStatus(stagedOnlyStatus), code: null, error: null } } },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(await screen.findByTestId('git-file-unstaged-src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-diff-content').textContent).toContain('unstaged-content');
    });
    // 未暂存组高亮、已暂存组不高亮
    expect(screen.getByTestId('git-file-unstaged-src/a.ts').parentElement?.className).toContain('bg-muted/70');

    fireEvent.click(screen.getByLabelText('暂存 src/a.ts'));
    await waitFor(() => {
      expect(screen.getByTestId('git-group-unstaged').textContent).not.toContain('src/a.ts');
    });
    await waitFor(() => {
      expect(screen.getByTestId('git-diff-content').textContent).toContain('staged-content');
    });
  });

  it('单轮变更：过滤 pre-revert 保护快照并按相邻快照计算区间', async () => {
    const checkpoint = (id: string, turnSeq: number, isPreRevert = false) => ({
      __typename: 'SessionCheckpoint',
      id,
      sessionId: 's1',
      turnSeq,
      commitSha: `sha-${id}`,
      changedFilesCount: 1,
      isPreRevert,
      createdAt: '2026-12-09T00:00:00.000Z',
    });
    const [prMock] = baseMocks();
    const mocks: MockLink.MockedResponse[] = [
      prMock,
      {
        request: { query: SESSION_CHECKPOINTS, variables: { sessionId: 's1' } },
        result: {
          data: {
            sessionCheckpoints: [
              checkpoint('ck-1', 1),
              checkpoint('ck-pre', 2, true),
              checkpoint('ck-2', 3),
            ],
          },
        },
      },
      {
        request: {
          query: SESSION_GIT_DIFF,
          variables: {
            sessionId: 's1',
            scope: 'CHECKPOINT_RANGE',
            filePath: null,
            staged: null,
            baseBranch: null,
            fromCheckpointId: 'ck-1',
            toCheckpointId: 'ck-2',
          },
        },
        result: {
          data: {
            sessionGitDiff: {
              __typename: 'SessionGitDiff',
              scope: 'CHECKPOINT_RANGE',
              baseBranch: null,
              fromRef: 'sha-ck-1',
              toRef: 'sha-ck-2',
              filePath: null,
              patch: null,
              truncated: false,
              sizeBytes: 0,
              generatedAt: '2026-12-09T00:00:00.000Z',
              files: [file('src/base.ts', 'added', 2, 0)],
            },
          },
        },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(screen.getByRole('radio', { name: '单轮变更' }));
    const select = await screen.findByTestId('git-checkpoint-select');
    await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(3));
    expect(select.querySelector('option[value="ck-pre"]')).toBeNull();
    expect(select.textContent).toContain('（至当前运行目录）');

    fireEvent.change(select, { target: { value: 'ck-1' } });
    expect(await screen.findByText('src/base.ts')).toBeInTheDocument();
    expect(screen.getByTestId('git-group-changes').textContent).toContain('第 1 轮变更');
  });

  it('AI 生成固定使用 WORKING_TREE 口径（VS_BASE/单轮不污染提交说明）', async () => {
    const mocks = [
      ...baseMocks(),
      {
        request: { query: GENERATE_SESSION_COMMIT_MESSAGE, variables: { sessionId: 's1', scope: 'WORKING_TREE' } },
        result: { data: { generateSessionCommitMessage: { message: 'feat: 未提交变更', model: 'gpt-test', truncatedInput: false } } },
      },
    ];
    renderPanel({}, mocks);

    fireEvent.click(screen.getByRole('radio', { name: '对比基准分支' }));
    fireEvent.click(await screen.findByTestId('git-generate-message'));
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-message')).toHaveValue('feat: 未提交变更');
    });
  });

  it('文件清单标注二进制文件', async () => {
    const binaryStatus: GitStatusData = {
      ...status,
      staged: [{ ...file('assets/logo.png'), binary: true, additions: null, deletions: null }],
      unstaged: [],
      untracked: [],
      totalCount: 1,
    };
    renderPanel({ status: binaryStatus });
    expect(await screen.findByTestId('git-binary-badge')).toHaveTextContent('二进制');
  });

  it('分离头状态禁用创建 PR 并提示先切换分支', async () => {
    renderPanel({ status: { ...status, currentBranch: null } });
    expect(await screen.findByTestId('git-detached-hint')).toHaveTextContent('请先切换分支');
    expect(screen.getByTestId('git-create-pr')).toBeDisabled();
  });

  it('提交说明草稿与维度选择在面板卸载后保留', async () => {
    const first = renderPanel();
    fireEvent.change(await screen.findByTestId('git-commit-message'), { target: { value: 'draft: 持久化' } });
    fireEvent.click(screen.getByRole('radio', { name: '对比基准分支' }));
    await waitFor(() => {
      expect(localStorage.getItem('zag:git-changes-draft:s1')).toContain('draft: 持久化');
    });
    first.unmount();

    renderPanel();
    expect(await screen.findByTestId('git-commit-message')).toHaveValue('draft: 持久化');
    expect(screen.getByRole('radio', { name: '对比基准分支' })).toHaveAttribute('aria-checked', 'true');
  });

  it('提交说明与 ahead/behind 具备可访问名称', async () => {
    renderPanel();
    expect(await screen.findByLabelText('提交说明')).toBe(screen.getByTestId('git-commit-message'));
    expect(screen.getByLabelText('领先 1 个提交，落后 0 个提交')).toBe(screen.getByTestId('git-ahead-behind'));
  });
});

describe('GitChangesPanel checkpointUnsupported（PTY_CLI）', () => {
  it('隐藏单轮变更并展示不支持自动轮次快照空态', () => {
    renderPanel({ checkpointUnsupported: true });
    expect(screen.getByTestId('git-checkpoint-unsupported')).toHaveTextContent('终端 CLI 会话不支持自动轮次快照');
    expect(screen.queryByText('单轮变更')).toBeNull();
    expect(screen.queryByTestId('git-checkpoint-select')).toBeNull();
  });
});
