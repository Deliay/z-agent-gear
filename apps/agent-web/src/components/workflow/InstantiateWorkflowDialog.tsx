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
  INSTANTIATE_WORKFLOW,
  type InstantiateSource,
  type InstantiateWorkflowInput,
  type ResourceScopeIsolationMode,
} from '@/graphql/workflow'
import { useHomeOverview } from '@/stores/homeOverview'
import { HOME_OVERVIEW } from '@/graphql/home'
import { validateWorkflowName } from '@/lib/workflow-name'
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

const SOURCES: { value: InstantiateSource; label: string; desc: string }[] = [
  { value: 'CONFIGURED', label: '已配置工作流', desc: '从已配置的副本实例化' },
  { value: 'TEMPLATE', label: '模板', desc: '从模板实例化，不落地已配置工作流' },
  { value: 'BLANK', label: '空白', desc: '从零搭建节点图后实例化' },
]

interface InstantiateWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workingDirectoryId?: string
  controllerId: string
}

export default function InstantiateWorkflowDialog({
  open,
  onOpenChange,
  workingDirectoryId,
  controllerId,
}: InstantiateWorkflowDialogProps) {
  const navigate = useNavigate()
  // 来源与目标
  const [source, setSource] = useState<InstantiateSource>('CONFIGURED')
  const [sourceId, setSourceId] = useState('')
  const [name, setName] = useState('')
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
  const [refreshFailed, setRefreshFailed] = useState(false)

  const { data: homeData, refetch: refetchHome } = useHomeOverview()
  const { data: workingDirectoriesData, refetch: refetchWorkingDirectories } = useQuery<GetVisibleWorkingDirectoriesQuery>(
    GET_VISIBLE_WORKING_DIRECTORIES,
    { fetchPolicy: 'cache-and-network' },
  )
  const { data: gitData } = useQuery<DetectGitRepoQuery>(DETECT_GIT_REPO, {
    variables: { controllerId, workingDirectoryId: selectedWorkingDirectoryId },
    skip: !selectedWorkingDirectoryId,
  })
  const {
    data: capabilitiesData,
    loading: capabilitiesLoading,
  } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId },
    skip: !controllerId,
  })
  const [instantiateWorkflow] = useMutation<InstantiateWorkflowMutation>(INSTANTIATE_WORKFLOW)

  const selectedController =
    (homeData?.controllers ?? []).find((controller) => controller.id === controllerId) ?? null
  const configuredWorkflows = (homeData?.configuredWorkflows ?? []).filter(
    (workflow) => workflow.controllerId === controllerId,
  )
  const templates = homeData?.workflowTemplates ?? []
  const allWorkingDirectories = workingDirectoriesData?.visibleWorkingDirectories ?? []
  const enabledWorkingDirectories = allWorkingDirectories.filter(
    (w) => w.controllerId === controllerId && w.isEnabled,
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
    setName('')
    autoFilledNameRef.current = ''
    setDraftNodes([])
    setDraftKey('')
    setAdvancedOpen(false)
    // 设置默认工作目录：优先使用传入值，否则使用第一个 enabled 工作目录
    setSelectedWorkingDirectoryId(workingDirectoryId || enabledWorkingDirectories[0]?.id || '')
    // 每次打开都重新计算默认值：不继承上一次打开时的取消勾选 / 执行模式选择
    userTouchedWorktreeRef.current = false
    setCreateWorkflowWorktree(isGitRepo)
    userTouchedIsolationRef.current = false
    setIsolationMode(
      resolveInstantiateIsolationMode({
        source: 'CONFIGURED',
        preference: null,
        controller: selectedController,
      }).mode,
    )
    setError(null)
    setSubmitting(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // enabledWorkingDirectories 查询延迟返回时，补充设置默认工作目录
  useEffect(() => {
    if (open && !selectedWorkingDirectoryId && enabledWorkingDirectories.length > 0) {
      setSelectedWorkingDirectoryId(enabledWorkingDirectories[0].id)
    }
  }, [open, selectedWorkingDirectoryId, enabledWorkingDirectories])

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
  // 摘要阻断原因即主按钮禁用原因（名称/工作目录/缺 Harness/不可用 Harness/非 Git 需 Worktree）
  const blockedBySummary = summary.blockedReason !== null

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
    // 未手输名称时清空，待新来源选中后自动填充
    if (!name || name === autoFilledNameRef.current) {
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
    if (!name || name === autoFilledNameRef.current) {
      const next = sourceName ?? ''
      autoFilledNameRef.current = next
      setName(next)
    }
    setError(null)
  }

  const handleNameChange = (value: string) => {
    setName(value)
    setError(null)
  }

  const validateTarget = (): string | null => {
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
      return
    }
    ensureDraft()
    setError(null)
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
      return
    }
    const nodesToSubmit = ensureDraft()
    if (
      nodesToSubmit.some((node) => node.requiresWorktree && node.agentConfig?.initNewWorktree) &&
      !isGitRepo
    ) {
      setError('当前工作目录不支持 Git，无法实例化需要 Worktree 的工作流')
      return
    }
    const nextErrors = validateConfiguredNodes(nodesToSubmit)
    if (nextErrors.length > 0) {
      setError(nextErrors[0])
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const input: InstantiateWorkflowInput = {
        source,
        configuredWorkflowId: source === 'CONFIGURED' ? sourceId : null,
        templateId: source === 'TEMPLATE' ? sourceId : null,
        controllerId,
        workingDirectoryId: selectedWorkingDirectoryId,
        name: name.trim(),
        nodes: nodesToSubmit.map(toConfiguredNodeInput),
        createWorkflowWorktree: isGitRepo ? createWorkflowWorktree : false,
        // 已配置工作流且未手动切换时省略 isolationMode，由服务端按偏好与实时能力权威解析
        ...(source === 'CONFIGURED' && !userTouchedIsolationRef.current
          ? {}
          : { isolationMode }),
      }
      const { data } = await instantiateWorkflow({
        variables: { input },
        // 实例化后刷新首页聚合数据（侧边栏工作流集中列表随之更新）
        refetchQueries: [{ query: HOME_OVERVIEW }],
      })
      const instanceId = data?.instantiateWorkflow?.id
      toast.success('工作流实例已创建')
      onOpenChange(false)
      if (instanceId) navigate(`/workflows/${instanceId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '实例化失败，请重试')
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          {refreshFailed && (
            <p className="text-xs text-muted-foreground">列表刷新失败，可重试</p>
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
                  <SelectTrigger className="w-full" aria-label="工作目录">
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
              </div>

              {executionModeControl}

              {isConfigured && selectedWorkflow && (
                <>
                  {summaryCard}

                  {!advancedOpen && (
                    <BatchAgentConfigToolbar
                      controllerId={controllerId}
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
                          controllerId={controllerId}
                          capabilitiesLoading={capabilitiesLoading}
                          resetKey={sourceKey}
                        />
                      </div>
                    )}
                  </div>

                  {worktreeControl}
                </>
              )}

              {!isConfigured && step === 1 && error && (
                <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
                  {error}
                </div>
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
                controllerId={controllerId}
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

              {error && (
                <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
                  {error}
                </div>
              )}
            </>
          )}

          {isConfigured && selectedWorkflow && error && (
            <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
              {error}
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
              disabled={!selectedWorkflow || !draftReady || blockedBySummary || submitting}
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
              disabled={blockedBySummary || submitting}
            >
              {submitting ? '实例化中...' : '确认实例化'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
