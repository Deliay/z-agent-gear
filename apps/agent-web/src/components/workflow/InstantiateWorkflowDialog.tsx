import { filterAcpCapabilities } from '@/lib/acp-capabilities';
import { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation } from '@apollo/client/react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
  SelectItemText,
} from '@/components/ui/select'
import { DETECT_GIT_REPO, GET_ACP_CAPABILITIES, GET_VISIBLE_WORKING_DIRECTORIES } from '@/graphql/queries'
import type { DetectGitRepoQuery, GetAcpCapabilitiesQuery, GetVisibleWorkingDirectoriesQuery } from '@/graphql/types'
import {
  CREATE_WORKFLOW_FROM_ISSUE,
  INSTANTIATE_WORKFLOW,
  type CreateWorkflowFromIssueInput,
  type InstantiateSource,
  type InstantiateWorkflowInput,
  type ResourceScopeIsolationMode,
} from '@/graphql/workflow'
import { useHomeOverview } from '@/stores/homeOverview'
import { HOME_OVERVIEW } from '@/graphql/home'
import { deriveIssueWorkflowName, validateWorkflowName } from '@/lib/workflow-name'
import {
  extractGitHubTrackerError,
  isGitHubTrackerErrorCode,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import { cn } from '@/lib/utils'
import {
  degradeHint,
  isolationModeDescription,
  isolationModeLabel,
  resolveInstantiateIsolationMode,
  shouldShowResourceScopeDegradeHint,
} from '@/lib/resource-scope'
import {
  applyAgentConfigBatch,
  configuredNodeToEditable,
  templateNodeToEditable,
  createEmptyNode,
  summarizeNodes,
  toConfiguredNodeInput,
  validateConfiguredNodes,
  type AgentConfigSelection,
  type EditableNode,
} from './template-validation'
import WorkflowGraphEditor from './WorkflowGraphEditor'
import BatchAgentConfigToolbar from './BatchAgentConfigToolbar'

interface InstantiateWorkflowMutation {
  instantiateWorkflow: { id: string }
}

interface CreateWorkflowFromIssueMutation {
  createWorkflowFromIssue: { id: string }
}

export interface InstantiateIssueContext {
  repoFullName: string
  issueNumber: number
  title: string
}

const SOURCES: { value: InstantiateSource; label: string; desc: string }[] = [
  { value: 'CONFIGURED', label: '已配置工作流', desc: '从已配置的副本实例化' },
  { value: 'TEMPLATE', label: '模板', desc: '从模板实例化，不落地已配置工作流' },
  { value: 'BLANK', label: '空白', desc: '从零搭建节点图后实例化' },
]

interface InstantiateWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workingDirectoryId?: string | null
  /** 非 Issue 模式为必填调用方上下文；Issue 模式下作为可选默认控制器 */
  controllerId?: string | null
  /** 存在时进入 Issue 模式：默认名称取 Issue 标题派生、可选控制器并调用 createWorkflowFromIssue */
  issueContext?: InstantiateIssueContext
  /** GITHUB_SCOPE_INSUFFICIENT 缺少 extensions.managementUrl 时的兜底授权管理地址 */
  fallbackManagementUrl?: string | null
  /** 传入时由调用方处理创建成功后的 toast/关闭/跳转 */
  onCreated?: (instance: { id: string }) => void
}

function isControllerSelectable(controller: {
  status?: string | null
  type?: string | null
  cloudHost?: { status?: string | null; deletedAt?: string | null } | null
}): boolean {
  if (controller.status !== 'online') return false
  if (controller.type !== 'cloud') return true
  const host = controller.cloudHost
  return Boolean(host && host.status === 'RUNNING' && !host.deletedAt)
}

function resolveIssueMutationError(
  err: unknown,
  fallbackManagementUrl?: string | null,
): { message: string; managementUrl: string | null } {
  const info = extractGitHubTrackerError(err)
  if (info.code && isGitHubTrackerErrorCode(info.code)) {
    const managementUrl =
      info.code === 'GITHUB_SCOPE_INSUFFICIENT'
        ? resolveGitHubManagementUrl(
            info,
            fallbackManagementUrl
              ? [{ installations: [{ managementUrl: fallbackManagementUrl }] }]
              : undefined,
          ) ?? null
        : null
    return { message: info.message, managementUrl }
  }
  return {
    message: info.rawMessage || (err instanceof Error ? err.message : '实例化失败，请重试'),
    managementUrl: null,
  }
}

export default function InstantiateWorkflowDialog({
  open,
  onOpenChange,
  workingDirectoryId,
  controllerId,
  issueContext,
  fallbackManagementUrl = null,
  onCreated,
}: InstantiateWorkflowDialogProps) {
  const navigate = useNavigate()
  // 来源与目标
  const [source, setSource] = useState<InstantiateSource>('CONFIGURED')
  const [sourceId, setSourceId] = useState('')
  const [name, setName] = useState('')
  const [selectedControllerId, setSelectedControllerId] = useState('')
  const [selectedWorkingDirectoryId, setSelectedWorkingDirectoryId] = useState<string>(workingDirectoryId || '')
  // 节点草稿：TEMPLATE/BLANK 第二步编辑；CONFIGURED 一步直达摘要 / 快速覆盖 / 高级微调共用
  const [draftNodes, setDraftNodes] = useState<EditableNode[]>([])
  const [draftKey, setDraftKey] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // TEMPLATE/BLANK 两步中的步骤
  const [step, setStep] = useState<1 | 2>(1)
  const [createWorkflowWorktree, setCreateWorkflowWorktree] = useState(false)
  const userTouchedWorktreeRef = useRef(false)
  const [isolationMode, setIsolationMode] = useState<ResourceScopeIsolationMode>('SHARED')
  const userTouchedIsolationRef = useRef(false)
  const autoFilledNameRef = useRef('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorManagementUrl, setErrorManagementUrl] = useState<string | null>(null)
  const [refreshFailed, setRefreshFailed] = useState(false)

  const { data: homeData, refetch: refetchHome } = useHomeOverview()
  const { data: workingDirectoriesData, refetch: refetchWorkingDirectories } = useQuery<GetVisibleWorkingDirectoriesQuery>(
    GET_VISIBLE_WORKING_DIRECTORIES,
    { fetchPolicy: 'cache-and-network' },
  )
  const allControllers = useMemo(() => homeData?.controllers ?? [], [homeData?.controllers])
  const selectableControllers = useMemo(
    () => (issueContext ? allControllers.filter((controller) => isControllerSelectable(controller)) : []),
    [allControllers, issueContext],
  )
  const effectiveControllerId = issueContext ? selectedControllerId : (controllerId ?? '')
  const { data: gitData } = useQuery<DetectGitRepoQuery>(DETECT_GIT_REPO, {
    variables: { controllerId: effectiveControllerId, workingDirectoryId: selectedWorkingDirectoryId },
    skip: !effectiveControllerId || !selectedWorkingDirectoryId,
  })
  const {
    data: capabilitiesData,
    loading: capabilitiesLoading,
  } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId: effectiveControllerId },
    skip: !effectiveControllerId,
  })
  const [instantiateWorkflow] = useMutation<InstantiateWorkflowMutation>(INSTANTIATE_WORKFLOW)
  const [createWorkflowFromIssue] = useMutation<CreateWorkflowFromIssueMutation>(CREATE_WORKFLOW_FROM_ISSUE)

  const selectedController =
    allControllers.find((controller) => controller.id === effectiveControllerId) ?? null
  const configuredWorkflows = (homeData?.configuredWorkflows ?? []).filter(
    (workflow) => workflow.controllerId === effectiveControllerId,
  )
  const templates = homeData?.workflowTemplates ?? []
  const allWorkingDirectories = workingDirectoriesData?.visibleWorkingDirectories ?? []
  const enabledWorkingDirectories = allWorkingDirectories.filter(
    (w) => w.controllerId === effectiveControllerId && w.isEnabled !== false,
  )
  const availableAcpTypes = filterAcpCapabilities(capabilitiesData?.acpCapabilities)
    .filter((c) => c.available && c.type)
    .map((c) => c.type)

  const selectedWorkflow = configuredWorkflows.find((w) => w.id === sourceId)
  const selectedTemplate = templates.find((t) => t.id === sourceId)
  const sourceKey = `${source}:${sourceId}`
  const isGitRepo = gitData?.detectGitRepo?.isGitRepo ?? false
  const isolationResolution = resolveInstantiateIsolationMode({
    source,
    preference: selectedWorkflow?.preferredIsolationMode,
    controller: selectedController,
  })

  const loadNodesForSource = (): EditableNode[] => {
    if (source === 'CONFIGURED') {
      return selectedWorkflow ? selectedWorkflow.nodes.map(configuredNodeToEditable) : []
    }
    if (source === 'TEMPLATE') {
      return selectedTemplate ? selectedTemplate.nodes.map(templateNodeToEditable) : []
    }
    return [createEmptyNode('HUMAN')]
  }

  /** 草稿仅在来源 key 变化时重建，往返 / 高级微调不覆盖用户修改 */
  const ensureDraft = (): EditableNode[] => {
    if (draftKey === sourceKey) return draftNodes
    const next = loadNodesForSource()
    setDraftKey(sourceKey)
    setDraftNodes(next)
    return next
  }

  // 「+」打开即刷新来源列表（MCP 新建的工作流/模板立即可见），失败保留旧列表并提示
  useEffect(() => {
    if (!open) return
    setRefreshFailed(false)
    Promise.all([
      Promise.resolve(refetchHome?.()),
      Promise.resolve(refetchWorkingDirectories?.()),
    ]).catch(() => setRefreshFailed(true))
    // refetch 引用稳定；仅在打开时刷新一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 打开对话框时重置状态；Worktree 默认值每次打开按 Git 探测结果重算
  useEffect(() => {
    if (!open) return
    setStep(1)
    setSource('CONFIGURED')
    setSourceId('')
    setDraftNodes([])
    setDraftKey('')
    setAdvancedOpen(false)
    setError(null)
    setErrorManagementUrl(null)
    setSubmitting(false)
    // 每次打开都重新计算默认值：不继承上一次打开时的取消勾选 / 执行模式选择
    userTouchedWorktreeRef.current = false
    userTouchedIsolationRef.current = false
    if (issueContext) {
      setName(deriveIssueWorkflowName(issueContext.repoFullName, issueContext.issueNumber, issueContext.title))
      autoFilledNameRef.current = ''
      const preferredControllerId =
        controllerId && selectableControllers.some((controller) => controller.id === controllerId)
          ? controllerId
          : ''
      const nextController =
        selectableControllers.find((controller) => controller.id === preferredControllerId) ?? null
      setSelectedControllerId(preferredControllerId)
      setSelectedWorkingDirectoryId('')
      setCreateWorkflowWorktree(false)
      setIsolationMode(
        resolveInstantiateIsolationMode({
          source: 'CONFIGURED',
          preference: null,
          controller: nextController,
        }).mode,
      )
    } else {
      setName('')
      autoFilledNameRef.current = ''
      setSelectedControllerId('')
      // 设置默认工作目录：优先使用传入值，否则使用第一个 enabled 工作目录
      setSelectedWorkingDirectoryId(workingDirectoryId || enabledWorkingDirectories[0]?.id || '')
      setCreateWorkflowWorktree(isGitRepo)
      setIsolationMode(
        resolveInstantiateIsolationMode({
          source: 'CONFIGURED',
          preference: null,
          controller: selectedController,
        }).mode,
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Issue 模式：页面上下文控制器可用时自动带入；已选控制器变为不可用时清空
  useEffect(() => {
    if (!open || !issueContext) return
    const selectableIds = selectableControllers.map((controller) => controller.id)
    if (selectedControllerId) {
      if (!selectableIds.includes(selectedControllerId)) setSelectedControllerId('')
      return
    }
    if (controllerId && selectableIds.includes(controllerId)) {
      setSelectedControllerId(controllerId)
    }
  }, [open, issueContext, controllerId, selectableControllers, selectedControllerId])

  // Issue 模式：工作目录始终绑定所选控制器且已启用，优先页面上下文目录，否则该控制器首个启用目录
  useEffect(() => {
    if (!open || !issueContext) return
    if (selectedWorkingDirectoryId && enabledWorkingDirectories.some((w) => w.id === selectedWorkingDirectoryId)) {
      return
    }
    const preferred =
      (workingDirectoryId && enabledWorkingDirectories.some((w) => w.id === workingDirectoryId)
        ? workingDirectoryId
        : null) ?? enabledWorkingDirectories[0]?.id ?? ''
    if (preferred !== selectedWorkingDirectoryId) setSelectedWorkingDirectoryId(preferred)
  }, [open, issueContext, selectedWorkingDirectoryId, enabledWorkingDirectories, workingDirectoryId])

  // enabledWorkingDirectories 查询延迟返回时，补充设置默认工作目录（非 Issue 模式保持既有行为）
  useEffect(() => {
    if (open && !issueContext && !selectedWorkingDirectoryId && enabledWorkingDirectories.length > 0) {
      setSelectedWorkingDirectoryId(enabledWorkingDirectories[0].id)
    }
  }, [open, issueContext, selectedWorkingDirectoryId, enabledWorkingDirectories])

  // isGitRepo 查询延迟返回时，用户未手动操作则跟随探测结果设置默认值
  useEffect(() => {
    if (!open || userTouchedWorktreeRef.current) return
    setCreateWorkflowWorktree(isGitRepo)
  }, [isGitRepo, open])

  // 来源 / 已配置偏好 / 控制器能力变化时，用户未手动切换则按自动解析结果预选
  useEffect(() => {
    if (!open || userTouchedIsolationRef.current) return
    setIsolationMode(isolationResolution.mode)
  }, [open, isolationResolution.mode])

  // 来源变化（source/sourceId）时按需重建草稿；同一来源内保持用户修改
  useEffect(() => {
    if (!open) return
    if (draftKey === sourceKey) return
    setDraftKey(sourceKey)
    setDraftNodes(loadNodesForSource())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceKey, draftKey])

  const summary = useMemo(
    () =>
      summarizeNodes(draftNodes, {
        name,
        hasWorkingDirectory: Boolean(selectedWorkingDirectoryId),
        availableServerTypes: capabilitiesLoading ? [] : availableAcpTypes,
        capabilitiesLoaded: !capabilitiesLoading && Boolean(capabilitiesData),
        isGitRepo,
      }),
    [draftNodes, name, selectedWorkingDirectoryId, capabilitiesLoading, availableAcpTypes, capabilitiesData, isGitRepo],
  )

  const draftReady = draftKey === sourceKey
  const nameLengthInvalid = name.trim() !== '' && validateWorkflowName(name) !== null
  // 摘要阻断原因即主按钮禁用原因（名称/工作目录/缺 Harness/不可用 Harness/非 Git 需 Worktree）
  const blockedBySummary = summary.blockedReason !== null || nameLengthInvalid

  const handleSourceChange = (next: InstantiateSource) => {
    if (next === source) return
    setSource(next)
    setSourceId('')
    userTouchedIsolationRef.current = false
    setIsolationMode(
      resolveInstantiateIsolationMode({
        source: next,
        preference: null,
        controller: selectedController,
      }).mode,
    )
    setStep(1)
    setAdvancedOpen(false)
    setError(null)
    setErrorManagementUrl(null)
    // Issue 模式默认名称绑定 Issue 标题，不被来源切换覆盖；非 Issue 模式保持既有自动命名
    if (!issueContext && (!name || name === autoFilledNameRef.current)) {
      setName('')
      autoFilledNameRef.current = ''
    }
  }

  const handleSourceIdSelect = (id: string, sourceName?: string) => {
    setSourceId(id)
    userTouchedIsolationRef.current = false
    const nextWorkflow =
      source === 'CONFIGURED' ? configuredWorkflows.find((workflow) => workflow.id === id) : undefined
    setIsolationMode(
      resolveInstantiateIsolationMode({
        source,
        preference: nextWorkflow?.preferredIsolationMode,
        controller: selectedController,
      }).mode,
    )
    // Issue 模式选定定义/模板不覆盖 Issue 默认名称；非 Issue 模式保持既有行为
    if (!issueContext && (!name || name === autoFilledNameRef.current)) {
      const next = sourceName ?? ''
      autoFilledNameRef.current = next
      setName(next)
    }
    setError(null)
    setErrorManagementUrl(null)
  }

  const handleControllerChange = (nextId: string) => {
    const value = nextId || ''
    if (value === selectedControllerId) return
    const nextController =
      selectableControllers.find((controller) => controller.id === value) ?? null
    setSelectedControllerId(value)
    // 切换控制器会清空来源选择与节点草稿，必须回到第一步，避免停留在无来源可选的非法第二步
    setStep(1)
    setAdvancedOpen(false)
    setSourceId('')
    setDraftKey('')
    setDraftNodes([])
    userTouchedIsolationRef.current = false
    setIsolationMode(
      resolveInstantiateIsolationMode({
        source,
        preference: null,
        controller: nextController,
      }).mode,
    )
    const nextDirectories = allWorkingDirectories.filter(
      (w) => w.controllerId === value && w.isEnabled !== false,
    )
    const preferredDirectoryId =
      workingDirectoryId && nextDirectories.some((w) => w.id === workingDirectoryId)
        ? workingDirectoryId
        : nextDirectories[0]?.id ?? ''
    setSelectedWorkingDirectoryId(preferredDirectoryId)
    setError(null)
    setErrorManagementUrl(null)
  }

  const handleNameChange = (value: string) => {
    setName(value)
    setError(null)
    setErrorManagementUrl(null)
  }

  const validateTarget = (): string | null => {
    if (issueContext && !effectiveControllerId) return '请选择一个控制器'
    const nameError = validateWorkflowName(name)
    if (nameError) return nameError
    if (!selectedWorkingDirectoryId) return '请选择一个工作目录'
    if (source === 'CONFIGURED' && !sourceId) return '请选择一个已配置工作流'
    if (source === 'TEMPLATE' && !sourceId) return '请选择一个模板'
    return null
  }

  const goToConfig = () => {
    const nextError = validateTarget()
    if (nextError) {
      setError(nextError)
      setErrorManagementUrl(null)
      return
    }
    ensureDraft()
    setError(null)
    setErrorManagementUrl(null)
    setStep(2)
  }

  const applyBatch = (
    selection: AgentConfigSelection,
    options: { onlyUnconfigured: boolean },
  ): number => {
    const result = applyAgentConfigBatch(draftNodes, selection, options)
    if (result.affectedCount > 0) setDraftNodes(result.nodes)
    return result.affectedCount
  }

  const handleSubmit = async () => {
    const targetError = validateTarget()
    if (targetError) {
      setError(targetError)
      setErrorManagementUrl(null)
      return
    }
    const nodesToSubmit = ensureDraft()
    if (
      nodesToSubmit.some((node) => node.requiresWorktree && node.agentConfig?.initNewWorktree) &&
      !isGitRepo
    ) {
      setError('当前工作目录不支持 Git，无法实例化需要 Worktree 的工作流')
      setErrorManagementUrl(null)
      return
    }
    const nextErrors = validateConfiguredNodes(nodesToSubmit)
    if (nextErrors.length > 0) {
      setError(nextErrors[0])
      setErrorManagementUrl(null)
      return
    }
    setSubmitting(true)
    setError(null)
    setErrorManagementUrl(null)
    try {
      const baseInput = {
        source,
        configuredWorkflowId: source === 'CONFIGURED' ? sourceId : null,
        templateId: source === 'TEMPLATE' ? sourceId : null,
        controllerId: effectiveControllerId,
        workingDirectoryId: selectedWorkingDirectoryId,
        name: name.trim(),
        nodes: nodesToSubmit.map(toConfiguredNodeInput),
        createWorkflowWorktree: isGitRepo ? createWorkflowWorktree : false,
        // 已配置工作流且未手动切换时省略 isolationMode，由服务端按偏好与实时能力权威解析
        ...(source === 'CONFIGURED' && !userTouchedIsolationRef.current
          ? {}
          : { isolationMode }),
      }
      if (issueContext) {
        const issueInput: CreateWorkflowFromIssueInput = {
          repoFullName: issueContext.repoFullName,
          issueNumber: issueContext.issueNumber,
          ...baseInput,
        }
        const { data } = await createWorkflowFromIssue({
          variables: { input: issueInput },
          // 创建工作流后刷新首页聚合数据（侧边栏工作流集中列表随之更新）
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        const instanceId = data?.createWorkflowFromIssue?.id
        if (onCreated) {
          onCreated({ id: instanceId ?? '' })
        } else {
          toast.success('工作流实例已创建')
          onOpenChange(false)
          if (instanceId) navigate(`/workflows/${instanceId}`)
        }
      } else {
        const input: InstantiateWorkflowInput = baseInput
        const { data } = await instantiateWorkflow({
          variables: { input },
          // 实例化后刷新首页聚合数据（侧边栏工作流集中列表随之更新）
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        const instanceId = data?.instantiateWorkflow?.id
        toast.success('工作流实例已创建')
        onOpenChange(false)
        if (instanceId) navigate(`/workflows/${instanceId}`)
      }
    } catch (err) {
      if (issueContext) {
        const mapped = resolveIssueMutationError(err, fallbackManagementUrl)
        setError(mapped.message)
        setErrorManagementUrl(mapped.managementUrl)
      } else {
        setError(err instanceof Error ? err.message : '实例化失败，请重试')
        setErrorManagementUrl(null)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const worktreeControl = (
    <>
      {isGitRepo && (
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="createWorkflowWorktree"
            checked={createWorkflowWorktree}
            onChange={(e) => {
              userTouchedWorktreeRef.current = true
              setCreateWorkflowWorktree(e.target.checked)
            }}
            className="h-4 w-4 rounded border-input"
          />
          <Label htmlFor="createWorkflowWorktree" className="text-sm">
            为工作流创建独立 Worktree
          </Label>
        </div>
      )}
      {!isGitRepo && (
        <div className="text-xs text-muted-foreground">
          当前工作目录不是 Git 仓库，无法创建 Worktree
        </div>
      )}
    </>
  )

  const executionModeControl = (
    <fieldset
      className="min-w-0 rounded-md border border-border p-3"
      data-testid="instantiate-isolation-mode"
    >
      <legend className="px-1 text-sm font-medium text-card-foreground">执行模式</legend>
      <div role="radiogroup" aria-label="执行模式" className="space-y-2">
        {(['SUB_WORKER', 'SHARED'] as ResourceScopeIsolationMode[]).map((mode) => {
          const checked = isolationMode === mode;
          return (
            <label
              key={mode}
              className={cn(
                'flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2.5 text-sm text-card-foreground transition-colors',
                checked ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-accent/40',
              )}
            >
              <input
                type="radio"
                name="workflow-isolation-mode"
                value={mode}
                aria-label={isolationModeLabel(mode)}
                data-testid={`instantiate-isolation-mode-${mode.toLowerCase()}`}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                checked={checked}
                onChange={() => {
                  userTouchedIsolationRef.current = true;
                  setIsolationMode(mode);
                }}
              />
              <span className="min-w-0">
                <span className="block font-medium break-words">{isolationModeLabel(mode)}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground break-words">
                  {isolationModeDescription(mode)}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {source === 'CONFIGURED' && selectedWorkflow && isolationResolution.explanation && (
        <p
          data-testid="instantiate-isolation-resolution-hint"
          className="mt-2 min-w-0 break-words rounded-md bg-muted/50 p-2 text-xs text-muted-foreground"
        >
          {isolationResolution.explanation}
        </p>
      )}
      {shouldShowResourceScopeDegradeHint(selectedController, isolationMode) && (
        <p
          data-testid="instantiate-resource-scope-degrade-hint"
          className="mt-2 min-w-0 break-words rounded-md bg-warning/10 p-2 text-xs text-warning-text"
        >
          {degradeHint}
        </p>
      )}
    </fieldset>
  );

  const summaryCard = (
    <div
      className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm"
      data-testid="instantiate-summary"
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>节点总数 {summary.total}</span>
        <span>人类 {summary.byType.HUMAN}</span>
        <span>AI {summary.byType.AI}</span>
        <span>旗帜 {summary.byType.FLAG}</span>
      </div>
      {summary.harnessGroups.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {summary.harnessGroups.map((group) => (
            <Badge
              key={`${group.acpServerType}-${group.modeId ?? ''}-${group.modelId ?? ''}`}
              variant="secondary"
            >
              {[group.acpServerType, group.modeId, group.modelId].filter(Boolean).join(' · ')} ×
              {group.count}
            </Badge>
          ))}
        </div>
      )}
      {summary.worktreeRequired.length > 0 && (
        <div className="text-xs text-muted-foreground">
          需要 Worktree：{summary.worktreeRequired.join('、')}
        </div>
      )}
      {summary.blockedReason && (
        <div className="text-xs text-warning-text">{summary.blockedReason}</div>
      )}
    </div>
  )

  const isConfigured = source === 'CONFIGURED'
  const title = isConfigured ? '实例化工作流' : step === 1 ? '实例化工作流' : '实例化前配置'
  const description = isConfigured
    ? '选择已配置工作流与目标后，确认摘要即可立即实例化；也可按需展开高级微调。'
    : step === 1
      ? '选择实例化来源与目标，随后在配置界面确认节点图后创建实例。'
      : '确认节点图与 Agent 配置，提交后将创建实例。'
  const controllerMissing = Boolean(issueContext && !effectiveControllerId)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {refreshFailed && (
            <p className="text-xs text-muted-foreground">列表刷新失败，可重试</p>
          )}

          {issueContext && (
            <div
              className="min-w-0 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
              data-testid="instantiate-issue-context"
            >
              <div className="min-w-0 font-medium text-foreground wrap-anywhere">
                来源 Issue：{issueContext.repoFullName}#{issueContext.issueNumber}
              </div>
              <div className="mt-0.5 min-w-0 wrap-anywhere">{issueContext.title}</div>
            </div>
          )}

          {issueContext && (
            <div className="space-y-1.5">
              <Label>控制器</Label>
              {selectableControllers.length === 0 ? (
                <p
                  className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground wrap-anywhere"
                  data-testid="instantiate-controller-empty"
                >
                  暂无可用控制器，请确认控制器在线且云容器运行中
                </p>
              ) : (
                <Select value={selectedControllerId} onValueChange={(value) => handleControllerChange(value || '')}>
                  <SelectTrigger className="w-full" aria-label="控制器" data-testid="instantiate-controller-select">
                    <SelectValue>
                      {selectedControllerId
                        ? selectedController?.name || selectedControllerId
                        : '选择控制器'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {selectableControllers.map((controller) => (
                      <SelectItem key={controller.id} value={controller.id}>
                        <SelectItemText>{controller.name}</SelectItemText>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
              {selectableControllers.length > 0 && !selectedControllerId && (
                <p className="text-xs text-muted-foreground" data-testid="instantiate-controller-required">
                  请选择控制器
                </p>
              )}
            </div>
          )}

          {(isConfigured || step === 1) && (
            <>
              <div className="space-y-1.5">
                <Label>实例化来源</Label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {SOURCES.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      aria-pressed={source === s.value}
                      className={cn(
                        'rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-accent',
                        source === s.value && 'border-primary bg-accent',
                      )}
                      onClick={() => handleSourceChange(s.value)}
                    >
                      <div className="font-medium">{s.label}</div>
                      <div className="text-xs text-muted-foreground">{s.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {source === 'CONFIGURED' && (
                <div className="space-y-1.5">
                  <Label>已配置工作流</Label>
                  {configuredWorkflows.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                      暂无已配置工作流，请先在「设置 → 工作流」中配置
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {configuredWorkflows.map((workflow) => (
                        <button
                          key={workflow.id}
                          type="button"
                          aria-pressed={sourceId === workflow.id}
                          className={cn(
                            'w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-accent',
                            sourceId === workflow.id && 'border-primary bg-accent',
                          )}
                          onClick={() => handleSourceIdSelect(workflow.id, workflow.name)}
                        >
                          <span className="flex flex-wrap items-center gap-1.5">
                            {workflow.name}
                            {workflow.sourceKind === 'REPO' && <Badge variant="outline">项目模板</Badge>}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {source === 'TEMPLATE' && (
                <div className="space-y-1.5">
                  <Label>工作流模板</Label>
                  <div className="space-y-1.5">
                    {templates.map((template) => (
                      <button
                        key={template.id}
                        type="button"
                        aria-pressed={sourceId === template.id}
                        className={cn(
                          'w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-accent',
                          sourceId === template.id && 'border-primary bg-accent',
                        )}
                        onClick={() => handleSourceIdSelect(template.id, template.name)}
                      >
                        {template.name}（v{template.version}）
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>实例名称</Label>
                <Input
                  aria-label="实例名称"
                  value={name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="如: 用户登录功能开发"
                  aria-invalid={validateWorkflowName(name) != null}
                />
                {!name.trim() ? null : validateWorkflowName(name) ? (
                  <p className="text-xs text-destructive-text">{validateWorkflowName(name)}</p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label>工作目录</Label>
                <Select
                  value={selectedWorkingDirectoryId}
                  onValueChange={(value) => setSelectedWorkingDirectoryId(value || '')}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label="工作目录"
                    disabled={controllerMissing}
                  >
                    <SelectValue>
                      {selectedWorkingDirectoryId
                        ? enabledWorkingDirectories.find((ws) => ws.id === selectedWorkingDirectoryId)?.name || selectedWorkingDirectoryId
                        : '选择工作目录'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {enabledWorkingDirectories.length === 0 ? (
                      <SelectItem value="" disabled>无可用工作目录</SelectItem>
                    ) : (
                      enabledWorkingDirectories.map((ws) => (
                        <SelectItem key={ws.id} value={ws.id}>
                          <SelectItemText>{ws.name}</SelectItemText>
                        </SelectItem>
                      ))
                    )}
                  </SelectPopup>
                </Select>
                {issueContext && effectiveControllerId && enabledWorkingDirectories.length === 0 && (
                  <p className="text-xs text-muted-foreground" data-testid="instantiate-workdir-empty">
                    当前控制器暂无可用的工作目录
                  </p>
                )}
              </div>

              {executionModeControl}

              {isConfigured && selectedWorkflow && (
                <>
                  {summaryCard}

                  {!advancedOpen && (
                    <BatchAgentConfigToolbar
                      controllerId={effectiveControllerId}
                      availableServerTypes={availableAcpTypes}
                      capabilitiesLoading={capabilitiesLoading}
                      targetCount={summary.byType.AI}
                      onApply={applyBatch}
                    />
                  )}

                  <div className="space-y-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-expanded={advancedOpen}
                      aria-controls={advancedOpen ? 'instantiate-advanced-editor' : undefined}
                      onClick={() => setAdvancedOpen((prev) => !prev)}
                    >
                      高级：微调节点配置
                    </Button>
                    {advancedOpen && (
                      <div id="instantiate-advanced-editor" className="min-w-0">
                        <WorkflowGraphEditor
                          nodes={draftNodes}
                          onNodesChange={setDraftNodes}
                          showAgentConfig
                          availableServerTypes={availableAcpTypes}
                          controllerId={effectiveControllerId}
                          capabilitiesLoading={capabilitiesLoading}
                          resetKey={sourceKey}
                        />
                      </div>
                    )}
                  </div>

                  {worktreeControl}
                </>
              )}
            </>
          )}

          {!isConfigured && step === 2 && (
            <>
              <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                实例名称：{name} · 来源：
                {SOURCES.find((s) => s.value === source)?.label}
                {source === 'TEMPLATE' && selectedTemplate
                  ? ` · ${selectedTemplate.name}`
                  : ''}
                {' · '}执行模式：{isolationModeLabel(isolationMode)}
              </div>

              <WorkflowGraphEditor
                nodes={draftNodes}
                onNodesChange={setDraftNodes}
                showAgentConfig
                availableServerTypes={availableAcpTypes}
                controllerId={effectiveControllerId}
                capabilitiesLoading={capabilitiesLoading}
                resetKey={sourceKey}
              />

              {worktreeControl}

              {blockedBySummary && summary.blockedReason && (
                <div
                  data-testid="instantiate-blocked-reason"
                  className="rounded-md bg-warning/10 p-3 text-sm text-warning-text"
                >
                  {summary.blockedReason}
                </div>
              )}
            </>
          )}

          {error && (
            <div
              className="min-w-0 rounded-md bg-destructive/10 p-3 text-sm text-destructive-text"
              role="alert"
              data-testid="instantiate-error"
            >
              <div className="min-w-0 wrap-anywhere">{error}</div>
              {errorManagementUrl && (
                <a
                  href={errorManagementUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1 text-xs text-info-text underline"
                  data-testid="instantiate-error-management-link"
                >
                  前往更新 GitHub 授权
                </a>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          {!isConfigured && step === 2 ? (
            <Button variant="outline" onClick={() => setStep(1)}>
              上一步
            </Button>
          ) : (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
          )}
          {isConfigured ? (
            <Button
              onClick={() => {
                void handleSubmit()
              }}
              disabled={!selectedWorkflow || !draftReady || blockedBySummary || submitting || controllerMissing}
            >
              {submitting ? '实例化中...' : '立即实例化'}
            </Button>
          ) : step === 1 ? (
            <Button onClick={goToConfig}>下一步</Button>
          ) : (
            <Button
              onClick={() => {
                void handleSubmit()
              }}
              disabled={blockedBySummary || submitting || controllerMissing}
            >
              {submitting ? '实例化中...' : '确认实例化'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
