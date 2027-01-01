import { beforeEach, describe, expect, it, vi } from 'vitest'
import GitHubTrackerPage from '@/pages/GitHubTrackerPage'
import { GET_GITHUB_ACCOUNTS } from '@/graphql/queries'
import {
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_LABELS,
  WORKING_DIRECTORY_GITHUB_REPO,
} from '@/graphql/github-tracker'
import {
  expectElementWithinAppViewport,
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setAppViewportOverride,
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
const LONG_LABEL_NAME = `标签${'长'.repeat(48)}`
const LONG_LABEL_DESCRIPTION = `描述${'x'.repeat(198)}`

const repoLabelsFixture = [
  { name: LONG_LABEL_NAME, color: '00AAFF', description: LONG_LABEL_DESCRIPTION },
  { name: 'Alpha', color: 'd73a4a', description: '缺陷修复' },
  { name: 'docs', color: null, description: null },
  ...Array.from({ length: 24 }, (_, index) => ({
    name: `label-${String(index).padStart(2, '0')}`,
    color: index % 2 === 0 ? 'ABCDEF' : null,
    description: index % 3 === 0 ? '用于验证长列表内部滚动与换行' : null,
  })),
]

interface LabelQueryState {
  noData?: boolean
  items?: typeof repoLabelsFixture
  truncated?: boolean
  loading?: boolean
  error?: unknown
}

let labelQueryState: LabelQueryState = {}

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
    if (query === REPO_LABELS) {
      return {
        data: labelQueryState.noData
          ? undefined
          : {
              repoLabels: {
                items: labelQueryState.items ?? repoLabelsFixture,
                source: 'GITHUB_APP',
                fetchedAt: '2026-12-24T03:00:00.000Z',
                truncated: labelQueryState.truncated ?? false,
              },
            },
        loading: labelQueryState.loading ?? false,
        error: labelQueryState.error,
        refetch: vi.fn(),
      }
    }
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
    labelQueryState = {}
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

  it('375px 移动端打开标签选择器：浮层完整落视口、长名称/描述不撑破、列表内部滚动且无横向溢出', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    await screen.getByTestId('github-label-trigger').click()
    const selector = screen.getByTestId('github-label-selector')
    await expect.element(selector).toBeVisible()
    const selectorEl = selector.element() as HTMLElement
    expectElementWithinViewport(selectorEl)
    expectElementWithinAppViewport(selectorEl)
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(selectorEl)

    const list = screen.getByTestId('github-label-list').element() as HTMLElement
    expectNoHorizontalOverflow(list)
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    // 超长名称/无空格描述仍在容器内截断，不撑破浮层宽度
    const longOption = screen.getByTestId(`github-label-option-${LONG_LABEL_NAME}`)
    await expect.element(longOption).toBeVisible()
    expectNoHorizontalOverflow(longOption.element() as HTMLElement)

    // 亮/暗主题：颜色点与文字保持可读（不硬编码具体色值）
    const colorDot = screen.getByTestId(`github-label-color-${LONG_LABEL_NAME}`).element() as HTMLElement
    expect(getComputedStyle(colorDot).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    const optionText = longOption.element().querySelector('span span') as HTMLElement
    expect(getComputedStyle(optionText).color).not.toBe('rgba(0, 0, 0, 0)')
  })

  it('软键盘有效视口帧下浮层/搜索框/列表位于有效视口内，列表最大高度随视口缩放，加载→错误切换保留搜索框与焦点', async () => {
    await setViewport({ width: 375, height: 820 })
    labelQueryState = { noData: true, loading: true }
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 })
    await screen.getByTestId('github-label-trigger').click()
    const selector = screen.getByTestId('github-label-selector')
    await expect.element(selector).toBeVisible()
    const selectorEl = selector.element() as HTMLElement
    expectElementWithinAppViewport(selectorEl)

    const search = screen.getByTestId('github-label-search')
    await expect.element(search).toBeVisible()
    const searchEl = search.element() as HTMLInputElement
    await search.fill('Alpha')
    expect(searchEl.value).toBe('Alpha')
    expect(document.activeElement).toBe(searchEl)

    // 加载 → 错误：重渲染后搜索框保持同一节点、输入值与焦点不丢
    labelQueryState = { noData: true, error: { graphQLErrors: [{ message: 'error', extensions: { code: 'GITHUB_UPSTREAM_ERROR' } }] } }
    await screen.rerender(<GitHubTrackerPage />)
    await expect.element(screen.getByTestId('github-label-query-error')).toBeVisible()
    const afterSearch = screen.getByTestId('github-label-search')
    expect(afterSearch.element()).toBe(searchEl)
    expect((afterSearch.element() as HTMLInputElement).value).toBe('Alpha')
    await expect.poll(() => document.activeElement === searchEl).toBe(true)
    expectElementWithinAppViewport(searchEl)
    expectElementWithinAppViewport(selector.element() as HTMLElement)
    expectNoHorizontalOverflow(document.documentElement)

    // 恢复数据（保留输入 Alpha 仍能过滤出列表）并注入软键盘有效视口：最大高度 = min(16rem, 480 * 0.45) = 216px
    labelQueryState = {}
    await screen.rerender(<GitHubTrackerPage />)
    await expect.element(screen.getByTestId('github-label-list')).toBeVisible()
    const list = screen.getByTestId('github-label-list').element() as HTMLElement
    await expect.poll(() => Number.parseFloat(getComputedStyle(list).maxHeight)).toBeCloseTo(216, 0)
    expectElementWithinAppViewport(selector.element() as HTMLElement)
    expectElementWithinAppViewport(list)

    // 已打开状态下动态收缩有效视口并派发帧变更事件：浮层与列表重新收敛到新有效视口
    setAppViewportOverride({ heightPx: 360, offsetTopPx: 80 })
    window.dispatchEvent(new Event('app-viewport-frame-change'))
    await expect
      .poll(() => Number.parseFloat(getComputedStyle(list).maxHeight))
      .toBeCloseTo(162, 0)
    await expect
      .poll(() => (selector.element() as HTMLElement).getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(80 + 360 + 1)
    expectElementWithinAppViewport(selector.element() as HTMLElement)
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('暗色主题下标签选择器浮层与列表文字/颜色点可读', async () => {
    await setViewport('MOBILE')
    const screen = await renderWithProviders(<GitHubTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
      theme: 'dark',
    })
    await expect.element(screen.getByTestId('github-list-item-42')).toBeVisible()
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    await screen.getByTestId('github-label-trigger').click()
    const selector = screen.getByTestId('github-label-selector')
    await expect.element(selector).toBeVisible()
    const option = screen.getByTestId('github-label-option-Alpha')
    await expect.element(option).toBeVisible()
    const dot = screen.getByTestId('github-label-color-Alpha').element() as HTMLElement
    expect(getComputedStyle(dot).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    const optionEl = option.element() as HTMLElement
    const text = optionEl.querySelector('span span') as HTMLElement
    const textColor = getComputedStyle(text).color
    const backgroundColor = getComputedStyle(selector.element() as HTMLElement).backgroundColor
    expect(textColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(textColor).not.toBe(backgroundColor)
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
