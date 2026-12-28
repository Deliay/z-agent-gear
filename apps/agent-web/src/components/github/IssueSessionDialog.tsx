import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
  GET_CONTROLLERS,
  GET_ENABLED_WORKING_DIRECTORIES,
} from '@/graphql/queries'
import { CREATE_SESSION_FROM_ISSUE } from '@/graphql/github-tracker'
import type {
  AcpCapabilityData,
  ControllerData,
  GetAcpCapabilitiesQuery,
  GetAcpServerOptionsQuery,
  GetControllersQuery,
  GetWorkingDirectoriesQuery,
  WorkingDirectoryData,
} from '@/graphql/types'
import type {
  CreateSessionFromIssueMutation,
  CreateSessionFromIssueMutationVariables,
} from '@/graphql/generated/operations'
import {
  extractGitHubTrackerError,
  githubTrackerErrorMessage,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import type { RepoIssueDetailData } from '@/lib/github-tracker'

type CreateSessionPayloadData = CreateSessionFromIssueMutation['createSessionFromIssue']

export interface IssueSessionDialogProps {
  open: boolean
  onClose: () => void
  detail: RepoIssueDetailData
  defaultControllerId?: string | null
  defaultWorkingDirectoryId?: string | null
  fallbackManagementUrl?: string | null
  onCreated?: (payload: CreateSessionPayloadData) => void
}

const DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function getDialogFocusables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute('aria-hidden') !== 'true',
  )
}

function isControllerSelectable(controller: ControllerData): boolean {
  if (controller.status !== 'online') return false
  if (controller.type !== 'cloud') return true
  return Boolean(controller.cloudHost && controller.cloudHost.status === 'RUNNING' && !controller.cloudHost.deletedAt)
}

export default function IssueSessionDialog({
  open,
  onClose,
  detail,
  defaultControllerId = null,
  defaultWorkingDirectoryId = null,
  fallbackManagementUrl = null,
  onCreated,
}: IssueSessionDialogProps) {
  const { data: controllersData } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    skip: !open,
  })
  const controllers = useMemo(() => controllersData?.controllers ?? [], [controllersData])
  const onlineControllers = useMemo(
    () => controllers.filter(isControllerSelectable),
    [controllers],
  )
  const onlineControllerIds = onlineControllers.map((controller) => controller.id).join(',')

  const [selectedController, setSelectedController] = useState('')
  const [selectedWorkingDirectory, setSelectedWorkingDirectory] = useState('')
  const [selectedAcpServer, setSelectedAcpServer] = useState('')
  const [selectedModeId, setSelectedModeId] = useState('')
  const [selectedModelId, setSelectedModelId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [managementUrl, setManagementUrl] = useState<string | null>(null)
  const [pendingContextFailure, setPendingContextFailure] = useState<{
    payload: CreateSessionPayloadData
    message: string
  } | null>(null)
  const pendingRef = useRef(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const previousFocusRef = useRef<HTMLElement | null>(null)

  // 关闭后焦点恢复到打开前触发元素（Escape/取消/完成均适用）
  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    previousFocusRef.current = active instanceof HTMLElement ? active : null
    return () => {
      const previous = previousFocusRef.current
      previousFocusRef.current = null
      if (previous && previous.isConnected) previous.focus()
    }
  }, [open])

  // 初始焦点与 pending 态切换后焦点收敛到弹窗内首个可聚焦控件
  useEffect(() => {
    if (!open) return
    const container = dialogRef.current
    if (!container) return
    const focusables = getDialogFocusables(container)
    if (focusables.length > 0) focusables[0].focus()
    else container.focus()
  }, [open, pendingContextFailure])

  // Escape 关闭（提交中不关闭）+ Tab 焦点陷阱
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!pendingRef.current) {
          event.preventDefault()
          onClose()
        }
        return
      }
      if (event.key !== 'Tab') return
      const container = dialogRef.current
      if (!container) return
      const focusables = getDialogFocusables(container)
      if (focusables.length === 0) {
        event.preventDefault()
        container.focus()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const inside = Boolean(active && container.contains(active))
      if (event.shiftKey) {
        if (!active || active === first || !inside) {
          event.preventDefault()
          last.focus()
        }
      } else if (!active || active === last || !inside) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  // 打开时按页面上下文带入默认控制器（仅在线可选）
  useEffect(() => {
    if (!open) return
    setError(null)
    setManagementUrl(null)
    setPendingContextFailure(null)
    const defaultController = onlineControllers.find((controller) => controller.id === defaultControllerId)
    setSelectedController(defaultController?.id ?? '')
    setSelectedWorkingDirectory(defaultController?.id ? defaultWorkingDirectoryId ?? '' : '')
    setSelectedAcpServer('')
    setSelectedModeId('')
    setSelectedModelId('')
    // onlineControllerIds 已代表在线控制器集合变化；避免数组引用抖动导致状态重置循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultControllerId, defaultWorkingDirectoryId, onlineControllerIds])

  const selectedControllerIsOnline = onlineControllers.some((controller) => controller.id === selectedController)

  const { data: workingDirectoriesData } = useQuery<GetWorkingDirectoriesQuery>(GET_ENABLED_WORKING_DIRECTORIES, {
    variables: { controllerId: selectedController },
    skip: !open || !selectedController || !selectedControllerIsOnline,
    fetchPolicy: 'cache-and-network',
  })
  const workingDirectories = useMemo(
    () =>
      (workingDirectoriesData?.workingDirectories ?? []).filter(
        (directory: WorkingDirectoryData) => directory.isEnabled !== false,
      ),
    [workingDirectoriesData],
  )

  useEffect(() => {
    if (!open || !selectedController) return
    if (selectedWorkingDirectory && workingDirectories.some((directory) => directory.id === selectedWorkingDirectory)) {
      return
    }
    if (defaultWorkingDirectoryId && workingDirectories.some((directory) => directory.id === defaultWorkingDirectoryId)) {
      setSelectedWorkingDirectory(defaultWorkingDirectoryId)
      return
    }
    const first = workingDirectories.find((directory) => directory.isEnabled !== false)
    setSelectedWorkingDirectory(first?.id ?? '')
  }, [open, selectedController, workingDirectories, selectedWorkingDirectory, defaultWorkingDirectoryId])

  const { data: acpData, loading: acpLoading } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId: selectedController },
    skip: !open || !selectedController || !selectedControllerIsOnline,
  })
  const harnesses = useMemo(() => {
    const capabilities: AcpCapabilityData[] = acpData?.acpCapabilities ?? []
    return capabilities.filter((capability) => capability.available)
  }, [acpData])

  useEffect(() => {
    if (!open || !selectedController) return
    if (selectedAcpServer && harnesses.some((harness) => harness.type === selectedAcpServer)) return
    setSelectedAcpServer(harnesses[0]?.type ?? '')
  }, [open, selectedController, harnesses, selectedAcpServer])

  const { data: optionsData } = useQuery<GetAcpServerOptionsQuery>(GET_ACP_SERVER_OPTIONS, {
    variables: { controllerId: selectedController, acpServerType: selectedAcpServer },
    skip: !open || !selectedController || !selectedControllerIsOnline || !selectedAcpServer,
  })
  const modes = optionsData?.acpServerOptions?.modes ?? []
  const models = optionsData?.acpServerOptions?.models ?? []

  useEffect(() => {
    setSelectedModeId('')
    setSelectedModelId('')
  }, [selectedController, selectedAcpServer])

  const handleControllerChange = (controllerId: string) => {
    setSelectedController(controllerId)
    setSelectedWorkingDirectory('')
    setSelectedAcpServer('')
    setSelectedModeId('')
    setSelectedModelId('')
    setError(null)
    setManagementUrl(null)
  }

  const [createSession] = useMutation<
    CreateSessionFromIssueMutation,
    CreateSessionFromIssueMutationVariables
  >(CREATE_SESSION_FROM_ISSUE)

  const selectedWorkingDirectoryValid = workingDirectories.some(
    (directory) => directory.id === selectedWorkingDirectory,
  )
  const canSubmit = Boolean(
    selectedController &&
      selectedControllerIsOnline &&
      selectedWorkingDirectory &&
      selectedWorkingDirectoryValid &&
      selectedAcpServer &&
      !submitting,
  )

  const handleSubmit = useCallback(async (event: React.FormEvent) => {
    event.preventDefault()
    if (pendingRef.current || !canSubmit) return
    pendingRef.current = true
    setSubmitting(true)
    setError(null)
    setManagementUrl(null)
    try {
      const { data } = await createSession({
        variables: {
          input: {
            repoFullName: detail.repoFullName,
            issueNumber: detail.issue.number,
            controllerId: selectedController,
            workingDirectoryId: selectedWorkingDirectory,
            acpServerType: selectedAcpServer,
            ...(selectedModeId ? { modeId: selectedModeId } : {}),
            ...(selectedModelId ? { modelId: selectedModelId } : {}),
          },
        },
      })
      const payload = data?.createSessionFromIssue
      if (!payload?.session) {
        setError('创建会话失败，请稍后重试')
        return
      }
      if (payload.contextAccepted === false) {
        setPendingContextFailure({
          payload,
          // 按错误码映射中文文案，仅对白名单 raw message 映射，不直接展示 payload.error 原始英文/内部信息
          message: githubTrackerErrorMessage(payload.code, {
            rawMessage: payload.error,
          }),
        })
        return
      }
      onCreated?.(payload)
      onClose()
    } catch (err) {
      const info = extractGitHubTrackerError(err)
      setError(info.message)
      if (info.code === 'GITHUB_SCOPE_INSUFFICIENT') {
        setManagementUrl(
          resolveGitHubManagementUrl(info, fallbackManagementUrl ? [{ installations: [{ managementUrl: fallbackManagementUrl }] }] : undefined) ??
            null,
        )
      }
    } finally {
      pendingRef.current = false
      setSubmitting(false)
    }
  }, [
    canSubmit,
    createSession,
    detail.issue.number,
    detail.repoFullName,
    fallbackManagementUrl,
    onClose,
    onCreated,
    selectedAcpServer,
    selectedController,
    selectedModeId,
    selectedModelId,
    selectedWorkingDirectory,
  ])

  if (!open) return null

  if (pendingContextFailure) {
    return (
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="fixed inset-0 z-50 bg-overlay/50"
        data-testid="issue-session-dialog"
      >
        <div className="app-overlay-frame pointer-events-none z-50 items-center justify-center">
        <div className="pointer-events-auto max-h-app-viewport-inset w-full max-w-md overflow-y-auto rounded-lg bg-card p-5 shadow-xl">
          <div className="flex items-start gap-2" data-testid="issue-session-context-failed">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning-text" aria-hidden />
            <div className="min-w-0 space-y-1">
              <h2 id={titleId} className="text-base font-semibold text-foreground">Issue 上下文未成功加入队列</h2>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {pendingContextFailure.message}
              </p>
              <p className="text-xs text-muted-foreground">
                会话已创建并保留。可进入会话后手动重新发送 Issue 内容，或关闭弹窗后重新创建。
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              data-testid="issue-session-context-failed-close"
            >
              关闭
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onCreated?.(pendingContextFailure.payload)
                onClose()
              }}
              data-testid="issue-session-enter"
            >
              进入会话
            </Button>
          </div>
        </div>
        </div>
      </div>
    )
  }

  const issue = detail.issue
  const closed = issue.state === 'CLOSED'

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 bg-overlay/50"
      data-testid="issue-session-dialog"
    >
      <div className="app-overlay-frame pointer-events-none z-50 items-center justify-center">
      <div className="pointer-events-auto max-h-app-viewport-inset w-full max-w-md overflow-y-auto rounded-lg bg-card p-5 shadow-xl">
        <h2 id={titleId} className="mb-3 text-base font-semibold text-foreground">创建会话处理此 Issue</h2>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-xs" data-testid="issue-session-summary">
            <p className="min-w-0 font-medium text-foreground wrap-anywhere">
              {detail.repoFullName} #{issue.number} {issue.title}
            </p>
            <p className="mt-1 text-muted-foreground">状态：{issue.state === 'OPEN' ? 'Open' : 'Closed'}</p>
            {closed && (
              <p className="mt-1 text-warning-text" data-testid="issue-session-closed-notice">
                该 Issue 当前为已关闭状态
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label htmlFor="issue-session-controller" className="block text-sm font-medium text-foreground">
              控制器
            </label>
            <select
              id="issue-session-controller"
              data-testid="issue-session-controller"
              value={selectedController}
              onChange={(event) => handleControllerChange(event.target.value)}
              disabled={submitting}
              className="h-8 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
            >
              <option value="">选择控制器</option>
              {onlineControllers.map((controller) => (
                <option key={controller.id} value={controller.id}>
                  {controller.name || controller.hostname}
                </option>
              ))}
            </select>
            {onlineControllers.length === 0 && (
              <p className="text-xs text-destructive-text" data-testid="issue-session-no-controller">
                暂无在线控制器，无法创建会话
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label htmlFor="issue-session-working-directory" className="block text-sm font-medium text-foreground">
              工作目录
            </label>
            <select
              id="issue-session-working-directory"
              data-testid="issue-session-working-directory"
              value={selectedWorkingDirectory}
              onChange={(event) => setSelectedWorkingDirectory(event.target.value)}
              disabled={!selectedController || submitting}
              className="h-8 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
            >
              <option value="">选择工作目录</option>
              {workingDirectories.map((directory) => (
                <option key={directory.id} value={directory.id}>
                  {directory.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="issue-session-harness" className="block text-sm font-medium text-foreground">
              Harness
            </label>
            <select
              id="issue-session-harness"
              data-testid="issue-session-harness"
              value={selectedAcpServer}
              onChange={(event) => setSelectedAcpServer(event.target.value)}
              disabled={!selectedController || acpLoading || submitting}
              className="h-8 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
            >
              <option value="">{acpLoading ? '检测可用 Harness…' : '选择 Harness'}</option>
              {harnesses.map((harness) => (
                <option key={harness.type} value={harness.type}>
                  {harness.type}
                </option>
              ))}
            </select>
            {selectedController && !acpLoading && harnesses.length === 0 && (
              <p className="text-xs text-destructive-text" data-testid="issue-session-no-harness">
                当前控制器暂无可用 Harness
              </p>
            )}
          </div>

          {(modes.length > 0 || models.length > 0) && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {modes.length > 0 && (
                <div className="min-w-0 space-y-1">
                  <label htmlFor="issue-session-mode" className="block text-sm font-medium text-foreground">
                    模式（可选）
                  </label>
                  <select
                    id="issue-session-mode"
                    data-testid="issue-session-mode"
                    value={selectedModeId}
                    onChange={(event) => setSelectedModeId(event.target.value)}
                    disabled={submitting}
                    className="h-8 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
                  >
                    <option value="">默认模式</option>
                    {modes.map((mode) => (
                      <option key={mode.id} value={mode.id}>{mode.name}</option>
                    ))}
                  </select>
                </div>
              )}
              {models.length > 0 && (
                <div className="min-w-0 space-y-1">
                  <label htmlFor="issue-session-model" className="block text-sm font-medium text-foreground">
                    模型（可选）
                  </label>
                  <select
                    id="issue-session-model"
                    data-testid="issue-session-model"
                    value={selectedModelId}
                    onChange={(event) => setSelectedModelId(event.target.value)}
                    disabled={submitting}
                    className="h-8 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
                  >
                    <option value="">默认模型</option>
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>{model.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          <p className="text-xs text-muted-foreground" data-testid="issue-session-readonly-note">
            将创建独立 Worktree 会话（分支与目录包含 issue-{issue.number} 语义后缀），并把 Issue 上下文作为初始任务加入队列。
          </p>

          {error && (
            <div
              className="flex min-w-0 flex-col gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
              role="alert"
              data-testid="issue-session-error"
            >
              <span className="wrap-anywhere">{error}</span>
              {managementUrl && (
                <a
                  href={managementUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-info-text underline"
                  data-testid="issue-session-management-link"
                >
                  <ExternalLink className="size-3" aria-hidden />
                  前往更新 GitHub 授权
                </a>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={submitting}
              data-testid="issue-session-cancel"
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!canSubmit}
              data-testid="issue-session-submit"
            >
              {submitting ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <CheckCircle2 className="size-3.5" aria-hidden />
              )}
              {submitting ? '创建中…' : '创建并开始处理'}
            </Button>
          </div>
        </form>
      </div>
      </div>
    </div>
  )
}
