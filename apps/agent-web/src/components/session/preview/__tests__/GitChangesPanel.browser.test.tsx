import { beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import GitChangesPanel, { type GitStatusData } from '../GitChangesPanel';
import { SESSION_GIT_DIFF, SESSION_PULL_REQUEST } from '../../../../graphql/queries';
import { REPO_PULL_REQUEST_DETAIL } from '../../../../graphql/github-tracker';
import {
  COMMIT_SESSION_CHANGES,
  CREATE_SESSION_PULL_REQUEST,
  PUSH_SESSION_BRANCH,
  STAGE_SESSION_GIT_FILES,
} from '../../../../graphql/mutations';

type Entry = GitStatusData['staged'][number];

const file = (path: string, changeType: Entry['changeType'] = 'modified'): Entry => ({
  path,
  oldPath: null,
  changeType,
  binary: false,
  additions: 2,
  deletions: 1,
});

const status: GitStatusData = {
  isGitRepo: true,
  currentBranch: 'feature/git-changes-delivery',
  baseBranch: 'main',
  ahead: 2,
  behind: 1,
  staged: [file('src/a.ts')],
  unstaged: [file('src/a.ts')],
  untracked: [file('src/new.ts', 'untracked')],
  totalCount: 2,
};

const emptyStatus: GitStatusData = { ...status, staged: [], unstaged: [], untracked: [], totalCount: 0 };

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

function diffVariables(filePath: string | null, staged: boolean | null) {
  return { sessionId: 's1', scope: 'WORKING_TREE', filePath, staged, baseBranch: null, fromCheckpointId: null, toCheckpointId: null };
}

function mocks(): MockLink.MockedResponse[] {
  return [
    { request: { query: SESSION_PULL_REQUEST, variables: { sessionId: 's1' } }, result: { data: { sessionPullRequest: null } } },
    // 暂存 / 提交成功后组件会主动 refetchDiff，提供多份相同响应避免 mock 耗尽
    ...[0, 1, 2].map(() => ({
      request: { query: SESSION_GIT_DIFF, variables: diffVariables('src/a.ts', true) },
      result: {
        data: {
          sessionGitDiff: {
            __typename: 'SessionGitDiff',
            scope: 'WORKING_TREE',
            baseBranch: null,
            fromRef: null,
            toRef: null,
            filePath: 'src/a.ts',
            patch: '@@ -1,1 +1,2 @@\n-context\n+staged change\n+another',
            truncated: false,
            sizeBytes: 30,
            generatedAt: '2026-12-09T00:00:00.000Z',
            files: [file('src/a.ts')],
          },
        },
      },
    })),
    {
      request: { query: STAGE_SESSION_GIT_FILES, variables: { sessionId: 's1', paths: ['src/a.ts'], staged: true } },
      result: { data: { stageSessionGitFiles: { success: true, status: mockStatus({ ...status, unstaged: [] }), code: null, error: null } } },
    },
    {
      request: { query: COMMIT_SESSION_CHANGES, variables: { sessionId: 's1', message: 'feat: 提交', stageAll: true } },
      result: { data: { commitSessionChanges: { success: true, commitSha: 'abcdef1234567', status: mockStatus(emptyStatus), code: null, error: null } } },
    },
    {
      request: { query: PUSH_SESSION_BRANCH, variables: { sessionId: 's1' } },
      result: { data: { pushSessionBranch: { success: true, branch: 'feature/git-changes-delivery', remote: 'origin', ahead: 0, behind: 0, code: null, error: null } } },
    },
    {
      request: {
        query: REPO_PULL_REQUEST_DETAIL,
        variables: { repoFullName: 'o/r', number: 7, refresh: false },
      },
      result: {
        data: {
          repoPullRequestDetail: {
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
              id: 'pr-7',
              repoFullName: 'o/r',
              number: 7,
              title: 'feat: 交付',
              state: 'OPEN',
              draft: false,
              authorLogin: 'octo',
              authorAvatarUrl: null,
              headBranch: 'feature/git-changes-delivery',
              baseBranch: 'main',
              createdAt: '2026-12-24T03:00:00.000Z',
              updatedAt: '2026-12-24T03:00:00.000Z',
              url: 'https://github.com/o/r/pull/7',
            },
            comments: [],
            reviewThreads: [],
            checkRuns: [],
          },
        },
      },
    },
    {
      request: {
        query: CREATE_SESSION_PULL_REQUEST,
        variables: { sessionId: 's1', title: 'feat: 交付', body: null, baseBranch: 'main', draft: false },
      },
      result: {
        data: {
          createSessionPullRequest: {
            success: true,
            created: true,
            pullRequest: {
              __typename: 'SessionPullRequest',
              number: 7,
              url: 'https://github.com/o/r/pull/7',
              title: 'feat: 交付',
              state: 'open',
              draft: false,
              baseBranch: 'main',
              headBranch: 'feature/git-changes-delivery',
              source: 'github_app',
            },
            code: null,
            error: null,
          },
        },
      },
    },
  ];
}

describe('GitChangesPanel（browser · T-GDCWB1/2）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('T-GDCWB1 真实交互闭环：看差异 → 暂存 → 提交 → 推送 → 创建 PR 弹窗', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(<GitChangesPanel sessionId="s1" status={status} />, { mocks: mocks() });

    await page.getByTestId('git-file-staged-src/a.ts').click();
    await expect.element(page.getByTestId('git-diff-content')).toHaveTextContent('staged change');

    await page.getByTestId('git-stage-unstaged-src/a.ts').click();
    await expect.element(page.getByTestId('git-group-unstaged')).not.toHaveTextContent('src/a.ts');

    await page.getByTestId('git-commit-message').fill('feat: 提交');
    await page.getByTestId('git-commit').click();
    await expect.element(page.getByTestId('git-empty')).toBeVisible();

    await page.getByTestId('git-push').click();

    await page.getByTestId('git-create-pr').click();
    await expect.element(page.getByTestId('create-pr-dialog')).toBeVisible();
    await page.getByTestId('create-pr-title').fill('feat: 交付');
    await page.getByTestId('create-pr-submit').click();
    await expect.element(page.getByTestId('git-view-pr')).toHaveTextContent('查看 PR #7');
  });

  it('T-GDCWB2 超长路径 + 长 patch + 窄视口无横向溢出', async () => {
    const longPath = `src/${'very-long-directory-name/'.repeat(10)}ReallyLongFileNameWithoutSpaces.tsx`;
    const longLine = `+${'x'.repeat(600)}`;
    const longStatus: GitStatusData = {
      ...status,
      staged: [file(longPath)],
      unstaged: [],
      untracked: [],
      totalCount: 1,
      baseBranch: `release/${'very-long-base-branch-name-'.repeat(5)}`,
    };
    const longMocks: MockLink.MockedResponse[] = [
      { request: { query: SESSION_PULL_REQUEST, variables: { sessionId: 's1' } }, result: { data: { sessionPullRequest: null } } },
      {
        request: { query: SESSION_GIT_DIFF, variables: diffVariables(longPath, true) },
        result: {
          data: {
            sessionGitDiff: {
              __typename: 'SessionGitDiff',
              scope: 'WORKING_TREE',
              baseBranch: null,
              fromRef: null,
              toRef: null,
              filePath: longPath,
              patch: `@@ -1,1 +1,1 @@\n${longLine}`,
              truncated: true,
              sizeBytes: 1024 * 1024 * 3,
              generatedAt: '2026-12-09T00:00:00.000Z',
              files: [file(longPath)],
            },
          },
        },
      },
    ];

    await setViewport('MOBILE_NARROW');
    await renderWithProviders(<GitChangesPanel sessionId="s1" status={longStatus} />, { mocks: longMocks });

    await page.getByTestId(`git-file-staged-${longPath}`).click();
    await expect.element(page.getByTestId('unified-diff-truncated')).toBeVisible();

    const panel = document.querySelector('[data-testid="git-changes-panel"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expectNoHorizontalOverflow(panel);
  });
});

describe('GitChangesPanel 四态（browser · T-GDCWB3）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const pullRequestMock = (sessionId: string): MockLink.MockedResponse => ({
    request: { query: SESSION_PULL_REQUEST, variables: { sessionId } },
    result: { data: { sessionPullRequest: null } },
  });

  it('加载态：不卸载面板，展示状态骨架', async () => {
    await renderWithProviders(<GitChangesPanel sessionId="s-loading" status={null} statusLoading />, {
      mocks: [pullRequestMock('s-loading')],
    });
    await expect.element(page.getByTestId('git-status-loading')).toBeVisible();
    await expect.element(page.getByTestId('git-changes-panel')).toBeVisible();
  });

  it('空态：无变更展示空状态提示', async () => {
    const empty: GitStatusData = {
      isGitRepo: true,
      currentBranch: 'feature/x',
      baseBranch: 'main',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    };
    await renderWithProviders(<GitChangesPanel sessionId="s-empty" status={empty} />, {
      mocks: [pullRequestMock('s-empty')],
    });
    await expect.element(page.getByTestId('git-empty')).toHaveTextContent('暂无未提交变更');
  });

  it('错误态：状态读取失败展示隔离错误与重试', async () => {
    await renderWithProviders(
      <GitChangesPanel
        sessionId="s-error"
        status={null}
        statusError="执行环境离线或超时，请稍后重试"
      />,
      { mocks: [pullRequestMock('s-error')] },
    );
    await expect.element(page.getByTestId('git-status-error')).toHaveTextContent('执行环境离线或超时');
    await expect.element(page.getByTestId('git-status-error')).toBeVisible();
  });

  it('差异错误态：单文件 diff 失败仅影响差异区，文件清单仍可浏览', async () => {
    const fileStatus: GitStatusData = {
      ...status,
      staged: [file('src/a.ts')],
      unstaged: [],
      untracked: [],
      totalCount: 1,
    };
    const mocks: MockLink.MockedResponse[] = [
      pullRequestMock('s1'),
      {
        request: { query: SESSION_GIT_DIFF, variables: diffVariables('src/a.ts', true) },
        error: new Error('diff failed'),
      },
    ];
    await renderWithProviders(<GitChangesPanel sessionId="s1" status={fileStatus} />, { mocks });

    await page.getByTestId('git-file-staged-src/a.ts').click();
    await expect.element(page.getByTestId('git-diff-error')).toBeVisible();
    await expect.element(page.getByTestId('git-file-list')).toBeVisible();
  });
});
