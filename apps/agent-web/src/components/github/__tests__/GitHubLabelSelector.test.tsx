import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import GitHubLabelSelector, { type GitHubLabelSelectorProps } from '../GitHubLabelSelector'
import type { RepoLabelsQuery } from '@/graphql/generated/operations'
import type { RepoIssueLabelData } from '@/lib/github-tracker'

const defaultItems: RepoIssueLabelData[] = [
  { name: 'Alpha', color: 'ABCDEF', description: '缺陷修复' },
  { name: 'beta', color: 'd73a4a', description: '性能优化' },
  { name: 'docs', color: null, description: null },
  { name: 'red-color', color: 'red', description: '非法颜色回退中性' },
]

function labelsData(items: RepoIssueLabelData[] = defaultItems, truncated = false): RepoLabelsQuery {
  return {
    repoLabels: {
      items,
      source: 'GITHUB_APP',
      fetchedAt: '2027-01-01T00:00:00.000Z',
      truncated,
    },
  }
}

function errorWithCode(code: string, extra: Record<string, unknown> = {}) {
  return { graphQLErrors: [{ message: 'error', extensions: { code, ...extra } }] }
}

function StatefulSelector(
  props: Omit<GitHubLabelSelectorProps, 'open' | 'onOpenChange'> & {
    initialOpen?: boolean
    onOpenChange?: (open: boolean) => void
  },
) {
  const { initialOpen = false, onOpenChange, ...rest } = props
  const [open, setOpen] = useState(initialOpen)
  return (
    <div>
      <span data-testid="selected-labels">{rest.selectedLabels.join(',')}</span>
      <GitHubLabelSelector
        {...rest}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          onOpenChange?.(next)
        }}
      />
    </div>
  )
}

function renderSelector(overrides: Partial<GitHubLabelSelectorProps> = {}) {
  const props: GitHubLabelSelectorProps = {
    repo: 'owner/repo',
    open: true,
    onOpenChange: vi.fn(),
    selectedLabels: [],
    onToggleLabel: vi.fn(() => true),
    onAddCustomLabel: vi.fn(() => true),
    labelQuery: {
      data: labelsData(),
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: labelsData() }),
    },
    managementUrlFallback: null,
    ...overrides,
  }
  return { ...render(<GitHubLabelSelector {...props} />), props }
}

describe('GitHubLabelSelector', () => {
  it('点击触发按钮打开浮层、关闭再打开清空搜索词并保留已选状态', () => {
    const onOpenChange = vi.fn()
    render(
      <StatefulSelector
        repo="owner/repo"
        selectedLabels={['Alpha']}
        onToggleLabel={vi.fn()}
        onAddCustomLabel={vi.fn()}
        labelQuery={{
          data: labelsData(),
          loading: false,
          error: undefined,
          refetch: vi.fn(),
        }}
        onOpenChange={onOpenChange}
      />,
    )
    const trigger = screen.getByTestId('github-label-trigger')
    expect(trigger).toHaveTextContent('添加标签')
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('github-label-selector')).toBeNull()

    fireEvent.click(trigger)
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    expect(screen.getByTestId('github-label-selector')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('github-label-search')).toHaveAttribute('aria-label', '搜索或添加标签')

    fireEvent.change(screen.getByTestId('github-label-search'), { target: { value: 'alp' } })
    expect(screen.getByTestId('github-label-search')).toHaveValue('alp')
    expect(screen.queryByTestId('github-label-option-beta')).toBeNull()

    // 点击外部关闭 → 清空搜索词；再次打开保留已选并展示全部标签
    fireEvent.mouseDown(document.body)
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(screen.queryByTestId('github-label-selector')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByTestId('github-label-search')).toHaveValue('')
    expect(screen.getByTestId('github-label-option-Alpha')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('github-label-option-beta')).toBeInTheDocument()
  })

  it('加载中保留搜索框与输入内容，加载完成不卸载输入框', () => {
    const refetch = vi.fn()
    const { rerender, props } = renderSelector({
      labelQuery: { data: undefined, loading: true, error: undefined, refetch },
      selectedLabels: ['bug'],
    })
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'alp' } })
    expect(screen.getByTestId('github-label-loading')).toHaveAttribute('aria-busy', 'true')
    expect(search).toHaveValue('alp')

    rerender(
      <GitHubLabelSelector
        {...props}
        labelQuery={{ data: labelsData(), loading: false, error: undefined, refetch }}
      />,
    )
    const sameSearch = screen.getByTestId('github-label-search')
    expect(sameSearch).toBe(search)
    expect(sameSearch).toHaveValue('alp')
    expect(screen.getByTestId('github-label-option-Alpha')).toBeInTheDocument()
    expect(screen.queryByTestId('github-label-option-beta')).toBeNull()
  })

  it('列表按名称升序展示颜色点/名称/描述，空描述不占位，已选态使用 aria-pressed 与勾选标记', () => {
    renderSelector({ selectedLabels: ['ALPHA'] })
    const alpha = screen.getByTestId('github-label-option-Alpha')
    const beta = screen.getByTestId('github-label-option-beta')
    const docs = screen.getByTestId('github-label-option-docs')
    // 名称升序（不区分大小写）
    const list = screen.getByTestId('github-label-list')
    const order = within(list)
      .getAllByTestId(/^github-label-option-/)
      .map((element) => element.getAttribute('data-testid'))
    expect(order).toEqual([
      'github-label-option-Alpha',
      'github-label-option-beta',
      'github-label-option-docs',
      'github-label-option-red-color',
    ])
    expect(alpha).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('github-label-check-Alpha')).toBeInTheDocument()
    expect(beta).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('github-label-check-beta')).toBeNull()
    expect(screen.getByTestId('github-label-color-Alpha').style.backgroundColor).toBe('rgb(171, 205, 239)')
    expect(screen.getByTestId('github-label-color-beta').style.backgroundColor).toBe('rgb(215, 58, 74)')
    // 缺色/非法色值回退中性标记（无内联色值）
    expect(screen.getByTestId('github-label-color-docs').style.backgroundColor).toBe('')
    expect(screen.getByTestId('github-label-color-red-color').style.backgroundColor).toBe('')
    expect(within(beta).getByText('性能优化')).toBeInTheDocument()
    expect(within(docs).queryByTitle('')).toBeNull()
    expect(docs.textContent).toBe('docs')
    // 列表容器达到滚动/高度约束且无静态 vh
    expect(screen.getByTestId('github-label-list').className).toContain(
      'max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))]',
    )
    expect(screen.getByTestId('github-label-list').className).toContain('overflow-y-auto')
  })

  it('按名称/描述大小写不敏感过滤，清空恢复全部；无匹配展示空态与自定义添加入口', () => {
    const onAddCustomLabel = vi.fn(() => true)
    renderSelector({ onAddCustomLabel })
    const search = screen.getByTestId('github-label-search')

    fireEvent.change(search, { target: { value: '缺陷' } })
    expect(screen.getByTestId('github-label-option-Alpha')).toBeInTheDocument()
    expect(screen.queryByTestId('github-label-option-beta')).toBeNull()
    // 有描述匹配项但无名称精确匹配时仍提供自定义添加入口
    expect(screen.getByTestId('github-label-custom-add')).toBeInTheDocument()

    fireEvent.change(search, { target: { value: '优化' } })
    expect(screen.getByTestId('github-label-option-beta')).toBeInTheDocument()
    expect(screen.queryByTestId('github-label-option-Alpha')).toBeNull()

    fireEvent.change(search, { target: { value: '没有匹配项' } })
    expect(screen.queryByTestId('github-label-option-Alpha')).toBeNull()
    expect(screen.getByTestId('github-label-no-match')).toHaveTextContent('没有匹配的标签')
    const customAdd = screen.getByTestId('github-label-custom-add')
    expect(customAdd).toHaveTextContent('添加自定义标签「没有匹配项」')
    fireEvent.click(customAdd)
    expect(onAddCustomLabel).toHaveBeenCalledWith('没有匹配项')

    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByTestId('github-label-option-Alpha')).toBeInTheDocument()
    expect(screen.getByTestId('github-label-option-beta')).toBeInTheDocument()
    expect(screen.getByTestId('github-label-option-docs')).toBeInTheDocument()
  })

  it('已有标签精确匹配回车切换而非重复新增；自定义输入回车/点击回调，失败保留输入', () => {
    const onToggleLabel = vi.fn(() => true)
    const onAddCustomLabel = vi.fn(() => true)
    renderSelector({ onToggleLabel, onAddCustomLabel })
    const search = screen.getByTestId('github-label-search')

    fireEvent.change(search, { target: { value: 'alpha' } })
    expect(screen.queryByTestId('github-label-custom-add')).toBeNull()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onToggleLabel).toHaveBeenCalledWith('Alpha')
    expect(onAddCustomLabel).not.toHaveBeenCalled()
    expect(search).toHaveValue('')

    onAddCustomLabel.mockReturnValueOnce(false)
    fireEvent.change(search, { target: { value: 'new-label' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onAddCustomLabel).toHaveBeenCalledWith('new-label')
    // 校验失败保留输入内容便于修改
    expect(search).toHaveValue('new-label')

    onAddCustomLabel.mockReturnValueOnce(true)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(search).toHaveValue('')
  })

  it('空仓库/截断提示；加载/错误/空态仍保留搜索框与手动输入兜底', () => {
    const onAddCustomLabel = vi.fn(() => true)
    const { unmount } = renderSelector({
      labelQuery: { data: labelsData([]), loading: false, error: undefined, refetch: vi.fn() },
      onAddCustomLabel,
    })
    expect(screen.getByTestId('github-label-empty')).toHaveTextContent('该仓库暂无标签，可手动输入标签名筛选')
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'manual' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onAddCustomLabel).toHaveBeenCalledWith('manual')
    unmount()

    renderSelector({
      labelQuery: { data: labelsData(defaultItems, true), loading: false, error: undefined, refetch: vi.fn() },
    })
    expect(screen.getByTestId('github-label-truncated')).toHaveTextContent(
      '标签较多，仅展示前部分标签，可手动输入其他标签名',
    )
  })

  it('错误态展示中文提示与重试（带 refresh:true），权限不足附管理链接，浮层不关闭且手输仍可用', () => {
    const refetch = vi.fn().mockResolvedValue({ data: labelsData() })
    const onAddCustomLabel = vi.fn(() => true)
    const onOpenChange = vi.fn()
    renderSelector({
      onAddCustomLabel,
      onOpenChange,
      managementUrlFallback: 'https://github.com/settings/installations/123',
      labelQuery: {
        data: undefined,
        loading: false,
        error: errorWithCode('GITHUB_SCOPE_INSUFFICIENT'),
        refetch,
      },
    })
    const error = screen.getByTestId('github-label-query-error')
    expect(error).toHaveTextContent('GitHub 授权权限不足')
    expect(error).toHaveTextContent('仍可手动输入标签名筛选')
    const link = screen.getByTestId('github-label-management-link')
    expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/123')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    fireEvent.click(screen.getByTestId('github-label-retry'))
    expect(refetch).toHaveBeenCalledWith({ refresh: true })

    const search = screen.getByTestId('github-label-search')
    expect(search).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.change(search, { target: { value: 'fallback-label' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onAddCustomLabel).toHaveBeenCalledWith('fallback-label')
  })

  it('各错误码文案映射正确；错误但有旧数据时保留旧列表；非权限错误不渲染授权链接', () => {
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['GITHUB_RATE_LIMITED', 'GitHub 请求过于频繁', { retryAfterSeconds: 17 }],
      ['GITHUB_REPO_NOT_AUTHORIZED', '仓库未授权或不存在', {}],
      ['GITHUB_GH_UNAVAILABLE', '本地只读来源不可用', {}],
      ['GITHUB_UPSTREAM_ERROR', 'GitHub 请求失败', {}],
    ]
    for (const [code, message, extra] of cases) {
      const { unmount } = renderSelector({
        labelQuery: {
          data: labelsData(),
          loading: false,
          error: errorWithCode(code, extra),
          refetch: vi.fn(),
        },
        managementUrlFallback: 'https://github.com/settings/installations/123',
      })
      expect(screen.getByTestId('github-label-query-error')).toHaveTextContent(message)
      expect(screen.queryByTestId('github-label-management-link')).toBeNull()
      // 有旧 data 时保留旧列表可选
      expect(screen.getByTestId('github-label-option-Alpha')).toBeInTheDocument()
      unmount()
    }
  })

  it('箭头键在搜索框与列表项之间移动焦点', () => {
    renderSelector()
    const search = screen.getByTestId('github-label-search')
    search.focus()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(screen.getByTestId('github-label-option-Alpha')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('github-label-option-Alpha'), { key: 'ArrowDown' })
    expect(screen.getByTestId('github-label-option-beta')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('github-label-option-beta'), { key: 'ArrowUp' })
    expect(screen.getByTestId('github-label-option-Alpha')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('github-label-option-Alpha'), { key: 'ArrowUp' })
    expect(search).toHaveFocus()
  })

  it('过滤态下自定义添加入口纳入同一方向键序列，回车确认添加/切换', () => {
    const onAddCustomLabel = vi.fn(() => true)
    const onToggleLabel = vi.fn(() => true)
    renderSelector({ onAddCustomLabel, onToggleLabel })
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'alp' } })
    search.focus()
    const customAdd = screen.getByTestId('github-label-custom-add')
    const alpha = screen.getByTestId('github-label-option-Alpha')
    expect(customAdd).toBeInTheDocument()
    expect(alpha).toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(customAdd).toHaveFocus()
    fireEvent.keyDown(customAdd, { key: 'ArrowDown' })
    expect(alpha).toHaveFocus()
    fireEvent.keyDown(alpha, { key: 'ArrowUp' })
    expect(customAdd).toHaveFocus()
    fireEvent.keyDown(customAdd, { key: 'ArrowUp' })
    expect(search).toHaveFocus()

    // 过滤态下自定义添加入口回车确认
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(customAdd).toHaveFocus()
    fireEvent.keyDown(customAdd, { key: 'Enter' })
    expect(onAddCustomLabel).toHaveBeenCalledWith('alp')
    expect(search).toHaveValue('')

    // 精确匹配标签（大小写不敏感）回车切换
    fireEvent.change(search, { target: { value: 'ALPHA' } })
    expect(screen.queryByTestId('github-label-custom-add')).toBeNull()
    search.focus()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(screen.getByTestId('github-label-option-Alpha')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('github-label-option-Alpha'), { key: 'Enter' })
    expect(onToggleLabel).toHaveBeenCalledWith('Alpha')
  })

  it('校验提示渲染在浮层内容区内并可被无障碍播报', () => {
    renderSelector({ validationError: '最多筛选 10 个标签' })
    const selector = screen.getByTestId('github-label-selector')
    const error = within(selector).getByTestId('github-label-error')
    expect(error).toHaveAttribute('role', 'alert')
    expect(error).toHaveAttribute('aria-live', 'assertive')
    expect(error).toHaveAttribute('aria-atomic', 'true')
    expect(error).toHaveTextContent('最多筛选 10 个标签')
    expect(screen.getByTestId('github-label-search')).toHaveAttribute('aria-describedby', 'github-label-error')
  })

  it('Esc 与点击外部关闭后焦点归还触发按钮', () => {
    render(
      <StatefulSelector
        repo="owner/repo"
        selectedLabels={[]}
        onToggleLabel={vi.fn()}
        onAddCustomLabel={vi.fn()}
        labelQuery={{
          data: labelsData(),
          loading: false,
          error: undefined,
          refetch: vi.fn(),
        }}
      />,
    )
    const trigger = screen.getByTestId('github-label-trigger')
    fireEvent.click(trigger)
    const search = screen.getByTestId('github-label-search')
    expect(search).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('github-label-selector')).toBeNull()
    expect(trigger).toHaveFocus()

    fireEvent.click(trigger)
    expect(screen.getByTestId('github-label-search')).toHaveFocus()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByTestId('github-label-selector')).toBeNull()
    expect(trigger).toHaveFocus()
  })
})
