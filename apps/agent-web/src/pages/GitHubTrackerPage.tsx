import { useMemo, useState } from 'react'
import { useQuery } from '@apollo/client/react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { ExternalLink, GitPullRequest, Settings } from 'lucide-react'
import MobileBackButton from '@/components/MobileBackButton'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import GitHubTrackerPanel from '@/components/github/GitHubTrackerPanel'
import IssueSessionDialog from '@/components/github/IssueSessionDialog'
import InstantiateWorkflowDialog from '@/components/workflow/InstantiateWorkflowDialog'
import { GET_GITHUB_ACCOUNTS } from '@/graphql/queries'
import { WORKING_DIRECTORY_GITHUB_REPO } from '@/graphql/github-tracker'
import type { GetGithubAccountsQuery } from '@/graphql/types'
import type { WorkingDirectoryGitHubRepoQuery } from '@/graphql/generated/operations'
import type { GitHubTrackerSource, RepoListState } from '@/graphql/generated/schema'
import type { CreateSessionFromIssueMutation } from '@/graphql/generated/operations'
import {
  extractGitHubTrackerError,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import {
  parseGitHubTrackerSearchParams,
  serializeGitHubTrackerSearchParams,
  sourceLabel,
  type RepoIssueDetailData,
} from '@/lib/github-tracker'
import { useWorkspaceAccess } from '@/stores/workspace'

interface RepoOption {
  repoFullName: string
  source: GitHubTrackerSource
  private?: boolean
  fromContext?: boolean
  managementUrl?: string | null
}

export default function GitHubTrackerPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { readOnly: workspaceReadOnly } = useWorkspaceAccess()
  const parsed = useMemo(() => parseGitHubTrackerSearchParams(searchParams), [searchParams])
  const context = useMemo(
    () =>
      parsed.controllerId && parsed.workingDirectoryId
        ? { controllerId: parsed.controllerId, workingDirectoryId: parsed.workingDirectoryId }
        : null,
    [parsed.controllerId, parsed.workingDirectoryId],
  )

  const { data: accountsData, loading: accountsLoading, error: accountsError, refetch: refetchAccounts } =
    useQuery<GetGithubAccountsQuery>(GET_GITHUB_ACCOUNTS, {
      fetchPolicy: 'cache-and-network',
    })
  const {
    data: contextRepoData,
    loading: contextLoading,
    error: contextError,
    refetch: refetchContextRepo,
  } = useQuery<WorkingDirectoryGitHubRepoQuery>(WORKING_DIRECTORY_GITHUB_REPO, {
    variables: {
      controllerId: context?.controllerId ?? '',
      workingDirectoryId: context?.workingDirectoryId ?? '',
    },
    skip: !context,
    fetchPolicy: 'network-only',
  })

  const accounts = useMemo(() => accountsData?.githubAccounts ?? [], [accountsData])
  const accountsRepos = useMemo(() => {
    const map = new Map<string, RepoOption>()
    for (const account of accounts) {
      for (const installation of account.installations ?? []) {
        for (const repo of installation.repos ?? []) {
          if (!repo.permissions.read) continue
          const key = repo.fullName.toLowerCase()
          if (!map.has(key)) {
            map.set(key, {
              repoFullName: repo.fullName,
              source: 'GITHUB_APP',
              private: repo.private,
              managementUrl: installation.managementUrl,
            })
          }
        }
      }
    }
    return [...map.values()]
  }, [accounts])

  const managementUrlFallback = useMemo(() => {
    for (const account of accounts) {
      for (const installation of account.installations ?? []) {
        if (installation.managementUrl) return installation.managementUrl
      }
    }
    return null
  }, [accounts])

  const contextRepo = contextRepoData?.workingDirectoryGitHubRepo ?? null
  const contextUnavailableMessage = useMemo(() => {
    if (!context || !contextRepo || contextRepo.canBrowse) return null
    if (contextRepo.code) {
      const info = extractGitHubTrackerError({ extensions: { code: contextRepo.code } })
      return info.message
    }
    return null
  }, [context, contextRepo])

  const repoOptions = useMemo(() => {
    const map = new Map<string, RepoOption>()
    for (const option of accountsRepos) map.set(option.repoFullName.toLowerCase(), option)
    if (contextRepo?.repoFullName && contextRepo.canBrowse) {
      const key = contextRepo.repoFullName.toLowerCase()
      const existing = map.get(key)
      map.set(key, {
        repoFullName: existing?.repoFullName ?? contextRepo.repoFullName,
        source: contextRepo.source ?? existing?.source ?? 'GH_CLI',
        private: existing?.private,
        fromContext: true,
        managementUrl: existing?.managementUrl ?? managementUrlFallback,
      })
    }
    return [...map.values()]
  }, [accountsRepos, contextRepo, managementUrlFallback])

  const explicitRepoParam = parsed.repo
  const matchesUnavailableContextRepo = Boolean(
    explicitRepoParam &&
      contextRepo?.repoFullName &&
      !contextRepo.canBrowse &&
      contextRepo.repoFullName.toLowerCase() === explicitRepoParam.toLowerCase(),
  )
  const selectedRepoOption = useMemo(() => {
    if (explicitRepoParam) {
      return (
        repoOptions.find(
          (option) => option.repoFullName.toLowerCase() === explicitRepoParam.toLowerCase(),
        ) ?? null
      )
    }
    if (repoOptions.length === 0) return null
    const contextOption = contextRepo?.repoFullName
      ? repoOptions.find(
          (option) => option.repoFullName.toLowerCase() === contextRepo.repoFullName?.toLowerCase(),
        )
      : undefined
    return contextOption ?? repoOptions[0] ?? null
  }, [repoOptions, explicitRepoParam, contextRepo])
  // 显式深链 repo 未授权与「上下文仓库暂不可浏览」区分：前者统一拒绝提示，后者展示上下文降级原因
  const explicitRepoUnauthorized = Boolean(explicitRepoParam) && !selectedRepoOption && !matchesUnavailableContextRepo
  const explicitRepoContextUnavailable =
    Boolean(explicitRepoParam) && !selectedRepoOption && matchesUnavailableContextRepo

  const [createDetail, setCreateDetail] = useState<RepoIssueDetailData | null>(null)
  const [createWorkflowDetail, setCreateWorkflowDetail] = useState<RepoIssueDetailData | null>(null)

  const updateParams = (patch: Partial<{
    repo: string | null
    tab: 'issues' | 'pulls'
    state: RepoListState
    labels: string[]
  }>) => {
    const next = serializeGitHubTrackerSearchParams({
      controllerId: parsed.controllerId,
      workingDirectoryId: parsed.workingDirectoryId,
      repo: patch.repo !== undefined ? patch.repo : parsed.repo ?? selectedRepoOption?.repoFullName ?? null,
      tab: patch.tab ?? parsed.tab,
      state: patch.state ?? parsed.state,
      labels: patch.labels ?? parsed.labels,
    })
    setSearchParams(new URLSearchParams(next))
  }

  const initialLoading =
    (accountsLoading && !accountsData) || (contextLoading && !contextRepoData && Boolean(context))
  const loadError = accountsError ?? contextError
  const loadErrorInfo = loadError ? extractGitHubTrackerError(loadError) : null
  const managementLink =
    loadErrorInfo?.code === 'GITHUB_SCOPE_INSUFFICIENT'
      ? resolveGitHubManagementUrl(
          loadErrorInfo,
          managementUrlFallback ? [{ installations: [{ managementUrl: managementUrlFallback }] }] : undefined,
        ) ?? null
      : null

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background" data-testid="github-tracker-page">
      <header className="flex shrink-0 min-w-0 flex-col gap-2 border-b border-border bg-card/40 px-4 py-3 md:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <MobileBackButton label="返回" />
          <div className="flex min-w-0 items-center gap-2">
            <GitPullRequest className="size-5 shrink-0 text-primary" aria-hidden />
            <h1 className="min-w-0 text-xl font-semibold text-foreground">Issues &amp; PRs</h1>
          </div>
          {repoOptions.length > 0 && selectedRepoOption && (
            <div className="flex min-w-0 flex-wrap items-center gap-2 md:ml-2">
              <label htmlFor="github-repo-select" className="text-xs font-medium text-muted-foreground">
                仓库
              </label>
              <select
                id="github-repo-select"
                data-testid="github-repo-select"
                value={selectedRepoOption.repoFullName}
                onChange={(event) => updateParams({ repo: event.target.value })}
                className="h-8 min-w-0 max-w-xs rounded-md border border-input bg-card px-2 text-sm text-foreground"
              >
                {repoOptions.map((option) => (
                  <option key={option.repoFullName} value={option.repoFullName}>
                    {option.repoFullName}
                    {option.source === 'GH_CLI' ? '（本地只读来源）' : ''}
                    {option.private ? '（私有）' : ''}
                  </option>
                ))}
              </select>
              <span
                className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
                data-testid="github-repo-source"
              >
                {sourceLabel(selectedRepoOption.source)}
              </span>
            </div>
          )}
        </div>
        {context && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="github-working-directory-context">
            <span>已带入当前工作目录上下文</span>
            {contextRepo?.repoFullName && contextRepo.canBrowse && (
              <span className="min-w-0 font-mono break-all">{contextRepo.repoFullName}</span>
            )}
          </div>
        )}
        {contextUnavailableMessage && (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text"
            role="status"
            data-testid="github-context-unavailable"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{contextUnavailableMessage}</span>
            {contextRepo?.code === 'GITHUB_SCOPE_INSUFFICIENT' && managementUrlFallback && (
              <a
                href={resolveGitHubManagementUrl(
                  { code: contextRepo.code, managementUrl: undefined },
                  [{ installations: [{ managementUrl: managementUrlFallback }] }],
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                <ExternalLink className="size-3" aria-hidden />
                前往更新 GitHub 授权
              </a>
            )}
            <button
              type="button"
              className="underline"
              onClick={() => void refetchContextRepo()}
            >
              重试
            </button>
          </div>
        )}
        {loadErrorInfo && !initialLoading && (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
            role="alert"
            data-testid="github-page-load-error"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{loadErrorInfo.message}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void refetchAccounts()
                if (context) void refetchContextRepo()
              }}
            >
              重试
            </Button>
            {managementLink && (
              <a
                href={managementLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                <ExternalLink className="size-3" aria-hidden />
                前往更新 GitHub 授权
              </a>
            )}
          </div>
        )}
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {initialLoading ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-6" aria-busy="true" data-testid="github-page-loading">
            <div className="space-y-3">
              <div className="h-6 w-48 animate-pulse rounded bg-muted" />
              <div className="h-40 w-full animate-pulse rounded-lg bg-muted" />
            </div>
          </div>
        ) : loadErrorInfo && repoOptions.length === 0 ? (
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            role="alert"
            data-testid="github-page-error-state"
          >
            <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <GitPullRequest className="size-8 text-muted-foreground/50" aria-hidden />
              <p className="text-sm font-medium text-foreground">仓库列表加载失败</p>
              <p className="max-w-md text-xs text-muted-foreground wrap-anywhere">{loadErrorInfo.message}</p>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  void refetchAccounts()
                  if (context) void refetchContextRepo()
                }}
              >
                重试
              </Button>
            </div>
          </div>
        ) : explicitRepoUnauthorized ? (
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            role="alert"
            data-testid="github-repo-unauthorized"
          >
            <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <GitPullRequest className="size-8 text-muted-foreground/50" aria-hidden />
              <p className="text-sm font-medium text-foreground">仓库未授权或不存在</p>
              <p className="text-xs text-muted-foreground">
                无法访问该仓库；请确认仓库已授权当前工作区，或切换为可浏览仓库。
              </p>
              {repoOptions.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => updateParams({ repo: null })}
                  data-testid="github-repo-unauthorized-clear"
                >
                  查看可浏览仓库
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => navigate('/settings')}
                  data-testid="github-repo-unauthorized-go-settings"
                >
                  <Settings className="size-3.5" aria-hidden />
                  前往设置绑定 GitHub
                </Button>
              )}
            </div>
          </div>
        ) : explicitRepoContextUnavailable ? (
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            role="status"
            data-testid="github-repo-context-unavailable"
          >
            <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <GitPullRequest className="size-8 text-muted-foreground/50" aria-hidden />
              <p className="text-sm font-medium text-foreground">当前工作目录仓库暂不可浏览</p>
              <p className="max-w-md text-xs text-muted-foreground wrap-anywhere">
                {contextUnavailableMessage || '当前环境无法通过本地只读来源读取该仓库。'}
              </p>
              {repoOptions.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => updateParams({ repo: null })}
                  data-testid="github-repo-context-clear"
                >
                  查看其他可浏览仓库
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => navigate('/settings')}
                  data-testid="github-repo-context-go-settings"
                >
                  <Settings className="size-3.5" aria-hidden />
                  前往设置绑定 GitHub
                </Button>
              )}
            </div>
          </div>
        ) : repoOptions.length === 0 || !selectedRepoOption ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex min-h-full flex-col items-center justify-center p-6">
              <EmptyState
                icon={GitPullRequest}
                title="暂无可浏览的 GitHub 仓库"
                description="请先在设置中绑定 GitHub 账号并授权仓库，或从工作目录入口连接本地 gh 只读来源。"
                action={
                  <Button type="button" size="sm" onClick={() => navigate('/settings')} data-testid="github-empty-go-settings">
                    <Settings className="size-3.5" aria-hidden />
                    前往设置绑定 GitHub
                  </Button>
                }
              />
            </div>
          </div>
        ) : (
          <GitHubTrackerPanel
            repo={selectedRepoOption.repoFullName}
            source={selectedRepoOption.source}
            context={context}
            tab={parsed.tab}
            state={parsed.state}
            labels={parsed.labels}
            onTabChange={(tab) => updateParams({ tab })}
            onStateChange={(state) => updateParams({ state })}
            onLabelsChange={(labels) => updateParams({ labels })}
            readOnly={workspaceReadOnly}
            workspaceReadOnly={workspaceReadOnly}
            managementUrlFallback={selectedRepoOption.managementUrl ?? managementUrlFallback}
            creatingIssueNumber={createDetail?.issue.number ?? null}
            onCreateSession={(detail) => setCreateDetail(detail)}
            creatingWorkflowIssueNumber={createWorkflowDetail?.issue.number ?? null}
            onCreateWorkflow={(detail) => setCreateWorkflowDetail(detail)}
          />
        )}
      </div>

      {createDetail && (
        <IssueSessionDialog
          open={createDetail != null}
          onClose={() => setCreateDetail(null)}
          detail={createDetail}
          defaultControllerId={parsed.controllerId}
          defaultWorkingDirectoryId={parsed.workingDirectoryId}
          fallbackManagementUrl={managementUrlFallback}
          onCreated={(payload) => {
            const sessionId = payload.session.id
            if (payload.contextAccepted === false) {
              toast.warning('会话已创建，但 Issue 上下文未成功加入队列')
            } else {
              toast.success('已创建会话并加入 Issue 上下文')
            }
            setCreateDetail(null)
            navigate(`/sessions/${sessionId}`)
          }}
        />
      )}

      {createWorkflowDetail && (
        <InstantiateWorkflowDialog
          open={createWorkflowDetail != null}
          onOpenChange={(open) => {
            if (!open) setCreateWorkflowDetail(null)
          }}
          issueContext={{
            repoFullName: createWorkflowDetail.repoFullName,
            issueNumber: createWorkflowDetail.issue.number,
            title: createWorkflowDetail.issue.title,
          }}
          controllerId={parsed.controllerId}
          workingDirectoryId={parsed.workingDirectoryId}
          fallbackManagementUrl={managementUrlFallback}
          onCreated={({ id }) => {
            toast.success('工作流实例已创建')
            setCreateWorkflowDetail(null)
            navigate(`/workflows/${id}`)
          }}
        />
      )}
    </div>
  )
}

// 保留页面内引用的类型入口，供测试与后续页面扩展复用
export type GitHubTrackerPageCreatedPayload = CreateSessionFromIssueMutation['createSessionFromIssue']
