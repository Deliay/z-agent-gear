import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ExternalLink, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { RepoLabelsQuery, RepoLabelsQueryVariables } from '@/graphql/generated/operations'
import { extractGitHubTrackerError, resolveGitHubManagementUrl } from '@/lib/github-tracker-errors'
import {
  filterRepoLabels,
  isLabelSelected,
  labelNameKey,
  resolveLabelDotColor,
  type RepoIssueLabelData,
} from '@/lib/github-tracker'
import { cn } from '@/lib/utils'

export interface GitHubLabelQueryState {
  data?: RepoLabelsQuery | undefined
  loading: boolean
  error?: unknown
  refetch: (variables?: Partial<RepoLabelsQueryVariables>) => Promise<unknown> | unknown
}

export interface GitHubLabelSelectorProps {
  repo: string
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedLabels: ReadonlyArray<string>
  /** 返回 false 表示校验失败需保留输入内容 */
  onToggleLabel: (name: string) => boolean | void
  /** 返回 false 表示校验失败需保留输入内容 */
  onAddCustomLabel: (value: string) => boolean | void
  labelQuery: GitHubLabelQueryState
  /** 标签校验失败提示（渲染在浮层内容区内，避免被浮层遮挡） */
  validationError?: string | null
  managementUrlFallback?: string | null
}

const EMPTY_LABELS: RepoIssueLabelData[] = []

function sortRepoLabels(labels: ReadonlyArray<RepoIssueLabelData>): RepoIssueLabelData[] {
  return [...labels].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
}

/**
 * Issues 筛选栏仓库标签选择器：按需展示、本地搜索、多选切换、手输兜底与异常降级。
 * 搜索框在加载/错误/空态下始终保持挂载，避免刷新或状态切换丢失输入与焦点。
 */
export default function GitHubLabelSelector({
  repo,
  open,
  onOpenChange,
  selectedLabels,
  onToggleLabel,
  onAddCustomLabel,
  labelQuery,
  validationError = null,
  managementUrlFallback = null,
}: GitHubLabelSelectorProps) {
  const [searchValue, setSearchValue] = useState('')
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const repoLabels = labelQuery.data?.repoLabels.items ?? EMPTY_LABELS
  const truncated = labelQuery.data?.repoLabels.truncated ?? false
  const sortedLabels = useMemo(() => sortRepoLabels(repoLabels), [repoLabels])
  const filteredLabels = useMemo(() => filterRepoLabels(sortedLabels, searchValue), [sortedLabels, searchValue])

  const trimmedSearch = searchValue.trim()
  const exactMatch = trimmedSearch
    ? sortedLabels.find((label) => labelNameKey(label.name) === labelNameKey(trimmedSearch))
    : undefined
  const showCustomAdd = trimmedSearch.length > 0 && !exactMatch

  const errorInfo = labelQuery.error ? extractGitHubTrackerError(labelQuery.error) : null
  const managementUrl =
    errorInfo?.code === 'GITHUB_SCOPE_INSUFFICIENT'
      ? resolveGitHubManagementUrl(
          errorInfo,
          managementUrlFallback ? [{ installations: [{ managementUrl: managementUrlFallback }] }] : undefined,
        ) ?? null
      : null

  useEffect(() => {
    if (!open) {
      setSearchValue('')
      return
    }
    searchInputRef.current?.focus()
  }, [open])

  const handleOpenChange = (next: boolean) => {
    if (!next) setSearchValue('')
    onOpenChange(next)
  }

  const focusableButtons = (): HTMLElement[] => {
    if (!rootRef.current) return []
    return Array.from(
      rootRef.current.querySelectorAll<HTMLElement>('[data-github-label-focusable="true"]:not([disabled])'),
    )
  }

  const focusByOffset = (current: HTMLElement | null, offset: number) => {
    const buttons = focusableButtons()
    if (buttons.length === 0) return
    if (!current) {
      buttons[offset > 0 ? 0 : buttons.length - 1]?.focus()
      return
    }
    const index = buttons.indexOf(current)
    const next = buttons[index + offset]
    if (next) {
      next.focus()
      return
    }
    if (offset < 0 && index <= 0) searchInputRef.current?.focus()
  }

  const submitCustom = () => {
    if (!trimmedSearch) return
    const accepted = onAddCustomLabel(trimmedSearch) !== false
    if (accepted) setSearchValue('')
  }

  const submitEnter = () => {
    if (!trimmedSearch) return
    if (exactMatch) {
      const accepted = onToggleLabel(exactMatch.name) !== false
      if (accepted) setSearchValue('')
      return
    }
    submitCustom()
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      submitEnter()
      return
    }
    if (event.key === 'ArrowDown') {
      const buttons = focusableButtons()
      if (buttons.length > 0) {
        event.preventDefault()
        buttons[0]?.focus()
      }
    }
  }

  const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusByOffset(event.currentTarget, 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusByOffset(event.currentTarget, -1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.click()
    }
  }

  const renderBody = () => {
    if (labelQuery.loading && !labelQuery.data) {
      return (
        <div className="space-y-1.5" aria-busy="true" data-testid="github-label-loading">
          {[0, 1, 2].map((index) => (
            <div key={index} className="animate-pulse space-y-1 rounded-md border border-border p-2">
              <div className="h-3 w-1/2 rounded bg-muted" />
              <div className="h-2.5 w-3/4 rounded bg-muted" />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">标签加载中…</p>
        </div>
      )
    }
    if (!labelQuery.data) return null
    if (repoLabels.length === 0) {
      if (labelQuery.error) return null
      return (
        <p className="px-1 py-2 text-xs text-muted-foreground" data-testid="github-label-empty">
          该仓库暂无标签，可手动输入标签名筛选
        </p>
      )
    }
    if (filteredLabels.length === 0) {
      return (
        <p className="px-1 py-2 text-xs text-muted-foreground" data-testid="github-label-no-match">
          没有匹配的标签
        </p>
      )
    }
    return (
      <div
        className="max-h-[min(16rem,calc(var(--app-viewport-height)*0.45))] min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain"
        data-testid="github-label-list"
      >
        <ul className="min-w-0 space-y-1">
          {filteredLabels.map((label) => {
            const selected = isLabelSelected(selectedLabels, label.name)
            const dotColor = resolveLabelDotColor(label.color)
            const description = label.description?.trim() ?? ''
            return (
              <li key={label.name} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={selected}
                  data-testid={`github-label-option-${label.name}`}
                  data-github-label-focusable="true"
                  onClick={() => onToggleLabel(label.name)}
                  onKeyDown={handleOptionKeyDown}
                  className={cn(
                    'flex w-full min-w-0 items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                    selected ? 'border-primary/30 bg-muted/70' : 'border-transparent hover:bg-muted/40',
                  )}
                >
                  {dotColor ? (
                    <span
                      className="mt-1 size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                      aria-hidden
                      data-testid={`github-label-color-${label.name}`}
                    />
                  ) : (
                    <span
                      className="mt-1 size-2.5 shrink-0 rounded-full bg-muted-foreground/40"
                      aria-hidden
                      data-testid={`github-label-color-${label.name}`}
                    />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="min-w-0 truncate text-xs font-medium text-foreground">{label.name}</span>
                    {description && (
                      <span
                        className="min-w-0 truncate text-xs text-muted-foreground"
                        title={label.description ?? undefined}
                      >
                        {label.description}
                      </span>
                    )}
                  </span>
                  {selected && (
                    <Check
                      className="mt-0.5 size-3.5 shrink-0 text-primary"
                      aria-hidden
                      data-testid={`github-label-check-${label.name}`}
                    />
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="github-label-trigger"
        >
          <Plus className="size-3.5" aria-hidden />
          添加标签
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        restoreFocusOnClose
        role="dialog"
        aria-label={`选择标签：${repo}`}
        className="w-80 max-w-[calc(100vw-0.5rem)] space-y-2 p-3"
        data-testid="github-label-selector"
      >
        <div ref={rootRef} className="flex min-w-0 flex-col gap-2" data-testid="github-label-selector-content">
          <Input
            ref={searchInputRef}
            aria-label="搜索或添加标签"
            aria-describedby={validationError ? 'github-label-error' : undefined}
            placeholder="搜索标签名称或描述，回车添加自定义标签"
            value={searchValue}
            onChange={(event) => setSearchValue(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            data-testid="github-label-search"
            className="h-7 text-xs"
          />
          {validationError && (
            <p
              id="github-label-error"
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className="min-w-0 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive-text wrap-anywhere"
              data-testid="github-label-error"
            >
              {validationError}
            </p>
          )}
          {showCustomAdd && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-auto w-full min-w-0 justify-start whitespace-normal text-left text-xs"
              data-testid="github-label-custom-add"
              data-github-label-focusable="true"
              onClick={submitCustom}
              onKeyDown={handleOptionKeyDown}
            >
              <Plus className="size-3 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={trimmedSearch}>
                添加自定义标签「{trimmedSearch}」
              </span>
            </Button>
          )}
          {errorInfo && (
            <div
              role="alert"
              className="space-y-1.5 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive-text"
              data-testid="github-label-query-error"
            >
              <p className="min-w-0 wrap-anywhere">{errorInfo.message}</p>
              <p className="text-muted-foreground">仍可手动输入标签名筛选。</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void labelQuery.refetch({ refresh: true })}
                  data-testid="github-label-retry"
                >
                  {labelQuery.loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                  重试
                </Button>
                {managementUrl && (
                  <a
                    href={managementUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-info-text underline"
                    data-testid="github-label-management-link"
                  >
                    <ExternalLink className="size-3" aria-hidden />
                    前往更新 GitHub 授权
                  </a>
                )}
              </div>
            </div>
          )}
          {renderBody()}
          {truncated && labelQuery.data && (
            <p
              className="border-t border-border pt-1.5 text-xs text-warning-text"
              data-testid="github-label-truncated"
            >
              标签较多，仅展示前部分标签，可手动输入其他标签名
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
