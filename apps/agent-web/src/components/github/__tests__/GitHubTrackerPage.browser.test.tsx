import { beforeEach, describe, expect, it, vi } from 'vitest'
import GitHubTrackerPage from '@/pages/GitHubTrackerPage'
import { GET_GITHUB_ACCOUNTS } from '@/graphql/queries'
import {
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  WORKING_DIRECTORY_GITHUB_REPO,
} from '@/graphql/github-tracker'
import {
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'

const mockUseQuery = vi.fn()
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  Toaster: () => null,
}))

const LONG_TITLE = `超长无空格标题${'x'.repeat(180)}`
const LONG_URL = `https://example.com/${'a'.repeat(220)}`

const issueDetail = {
  repoFullName: 'owner/repo',
  source: 'GITHUB_APP',
  fetchedAt: '2026-12-24T03:00:00.000Z',
  body: `# 长内容\n\n| 列一 | 列二 |\n|---|---|\n| ${'单元格内容'.repeat(20)} | ${LONG_URL} |\n\n${LONG_URL}`,
  commentsTruncated: false,
  issue: {
    id: 'issue-42',
    repoFullName: 'owner/repo',
    number: 42,
    title: LONG_TITLE,
    state: 'OPEN',
    authorLogin: 'alice',
    authorAvatarUrl: null,
    labels: [{ name: `标签${'长'.repeat(60)}`, color: 'ff0000', description: null }],
    commentCount: 1,
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-24T01:00:00.000Z',
    url: LONG_URL,
  },
  comments: [
    {
      id: 'c1',
      authorLogin: 'bob',
      authorAvatarUrl: null,
      body: LONG_URL,
      createdAt: '2026-12-24T01:00:00.000Z',
      updatedAt: '2026-12-24T01:00:00.000Z',
      url: LONG_URL,
    },
  ],
}

function installQueries() {
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
    if (query === GET_GITHUB_ACCOUNTS) {
      return {
        data: {
          githubAccounts: [
            {
              id: 'acc-1',
              githubUserId: 1,
              githubLogin: 'octo',
              githubAvatarUrl: null,
              workspaceId: 'ws-1',
              createdAt: '',
              installations: [
                {
                  id: 'inst-1',
                  installationId: 123,
                  managementUrl: 'https://github.com/settings/installations/123',
                  repos: [
                    {
                      id: 'r1',
                      repoId: 1,
                      repoName: 'repo',
                      fullName: 'owner/repo',
                      private: false,
                      permissions: { read: true, write: true },
                    },
                  ],
                },
              ],
            },
          ],
        },
        loading: false,
        error: undefined,
        refetch: vi.fn(),
      }
    }
    if (query === WORKING_DIRECTORY_GITHUB_REPO) {
      return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
    }
    if (query === REPO_ISSUES) {
      return {
        data: {
          repoIssues: {
            items: [issueDetail.issue],
            page: 1,
            perPage: 20,
            hasMore: false,
            source: 'GITHUB_APP',
            fetchedAt: '2026-12-24T03:00:00.000Z',
          },
        },
        loading: false,
        error: undefined,
        refetch: vi.fn(),
      }
    }
    if (query === REPO_ISSUE_DETAIL) {
      return {
        data: { repoIssueDetail: issueDetail },
        loading: false,
        error: undefined,
        refetch: vi.fn(),
      }
    }
    return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
  })
}

describe('GitHubTrackerPage / GitHubIssueDetail（browser · 响应式与溢出）', () => {
  beforeEach(() => {
    installQueries()
  })

  it('375px 移动端全屏单列钻取：列表→详情切换与超长标题/表格/链接无横向溢出', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })

    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    await screen.getByTestId('github-list-item-42').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent(LONG_TITLE)

    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-tracker-page').element() as HTMLElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-detail-pane').element() as HTMLElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-issue-detail').element() as HTMLElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-issue-actions').element() as HTMLElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-issue-body').element() as HTMLElement)
    for (const testId of [
      'github-issue-refresh',
      'github-issue-external-link',
      'github-issue-create-workflow',
      'github-issue-create-session',
    ]) {
      expectElementWithinViewport(screen.getByTestId(testId).element() as HTMLElement)
    }

    await screen.getByTestId('github-mobile-back-to-list').click()
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('桌面端列表 + 详情分栏可见且无横向溢出；详情创建按钮可访问名称清晰', async () => {
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    await screen.getByTestId('github-list-item-42').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()
    await expect.element(screen.getByTestId('github-list-pane')).toBeVisible()
    await expect.element(screen.getByTestId('github-detail-pane')).toBeVisible()

    const createButton = screen.getByTestId('github-issue-create-session')
    await expect.element(createButton).toBeVisible()
    expect(createButton.element().textContent).toContain('创建会话处理此 Issue')
    const createWorkflowButton = screen.getByTestId('github-issue-create-workflow')
    await expect.element(createWorkflowButton).toBeVisible()
    expect(createWorkflowButton.element().textContent).toContain('创建工作流')
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('移动端点击「创建工作流」打开 Issue 模式弹窗且窄视口无横向溢出', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    await screen.getByTestId('github-list-item-42').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()
    await screen.getByTestId('github-issue-create-workflow').click()
    await expect.element(screen.getByTestId('instantiate-issue-context')).toBeVisible()
    await expect
      .element(screen.getByTestId('instantiate-issue-context'))
      .toHaveTextContent('owner/repo#42')
    expectNoHorizontalOverflow(document.documentElement)
  })
})
