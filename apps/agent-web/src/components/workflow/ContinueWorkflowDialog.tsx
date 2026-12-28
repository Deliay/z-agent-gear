import { filterAcpCapabilities } from '@/lib/acp-capabilities';
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectIcon,
  SelectItem,
  SelectItemText,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DETECT_GIT_REPO, GET_ACP_CAPABILITIES, GET_CONTROLLERS, GET_VISIBLE_WORKING_DIRECTORIES } from '@/graphql/queries'
import { CREATE_WORKING_DIRECTORY } from '@/graphql/mutations'
import type {
  DetectGitRepoQuery,
  GetAcpCapabilitiesQuery,
  GetControllersQuery,
  GetVisibleWorkingDirectoriesQuery,
} from '@/graphql/types'
import { HOME_OVERVIEW } from '@/graphql/home'
import {
  CONTINUE_WORKFLOW_INSTANCE,
  GET_WORKFLOW_INSTANCE,
  type NodeHarnessMappingInput,
  type WorkflowInstanceData,
  type WorkflowNodeData,
} from '@/graphql/workflow'
import { useAcpServerOptions } from '@/hooks/useAcpServerOptions'
import AgentOptionField from './AgentOptionField'
import BatchAgentConfigToolbar from './BatchAgentConfigToolbar'
import type { AgentConfigSelection } from './template-validation'
import AddWorkingDirectoryDialog from '@/components/settings/AddWorkingDirectoryDialog'
import { harnessLabel } from '@/lib/harness-labels'

interface ContinueWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  instance: WorkflowInstanceData
}

interface ContinueWorkflowMutation {
  continueWorkflowInstance: { id: string; unavailableReason: string | null }
}

interface CreateWorkingDirectoryMutation {
  createWorkingDirectory: { id: string }
}

/** 单节点接续 Harness / Mode / Model 三元组 */
interface HarnessMapping {
  acpServerType: string
  modeId: string
  modelId: string
}

const EMPTY_MAPPING: HarnessMapping = { acpServerType: '', modeId: '', modelId: '' }

function HarnessMappingRow({
  node,
  value,
  controllerId,
  availableServerTypes,
  onChange,
}: {
  node: WorkflowNodeData
  value: HarnessMapping
  controllerId: string
  availableServerTypes: string[]
  onChange: (next: HarnessMapping) => void
}) {
  const { modes, models, probing } = useAcpServerOptions(controllerId, value.acpServerType)
  const original = node.agentConfig?.acpServerType

  return (
    <div
      className="min-w-0 space-y-2 rounded-lg border p-2"
      data-testid={`harness-mapping-${node.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{node.name}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
          原 Harness：{original ? harnessLabel(original) : '未设置'}
        </span>
        <Select
          value={value.acpServerType}
          onValueChange={(next) =>
            // 切换 Harness 原子清空该行 Mode / Model
            next && onChange({ acpServerType: next, modeId: '', modelId: '' })
          }
        >
          <SelectTrigger className="w-40" aria-label={`${node.name} Harness`}>
            <SelectValue>
              {value.acpServerType ? harnessLabel(value.acpServerType) : '请选择 Harness'}
            </SelectValue>
            <SelectIcon />
          </SelectTrigger>
          <SelectPopup>
            {availableServerTypes.length === 0 ? (
              <SelectItem value="" disabled>
                暂无可用 Harness
              </SelectItem>
            ) : (
              availableServerTypes.map((type) => (
                <SelectItem key={type} value={type}>
                  <SelectItemText>{harnessLabel(type)}</SelectItemText>
                </SelectItem>
              ))
            )}
          </SelectPopup>
        </Select>
        {!value.acpServerType && availableServerTypes.length > 0 && (
          <span className="w-full text-xs text-warning-text">原 Harness 不可用，请改选</span>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <AgentOptionField
          label="Mode（可选）"
          ariaLabel={`${node.name} Mode`}
          value={value.modeId}
          options={modes}
          probing={probing}
          disabled={!value.acpServerType}
          onChange={(modeId) => onChange({ ...value, modeId })}
        />
        <AgentOptionField
          label="模型（可选）"
          ariaLabel={`${node.name} 模型`}
          value={value.modelId}
          options={models}
          probing={probing}
          disabled={!value.acpServerType}
          onChange={(modelId) => onChange({ ...value, modelId })}
        />
      </div>
    </div>
  )
}

/**
 * 已实例化工作流接续对话框：
 * 新控制器（在线）→ 工作目录（既有工作目录或浏览目录新建）→ 创建新 Worktree（默认勾选）
 * → 逐节点 Harness / Mode / Model 三元组映射（列出全部未完成 AI 节点，默认沿用可用原配置）。
 */
export default function ContinueWorkflowDialog({
  open,
  onOpenChange,
  instance,
}: ContinueWorkflowDialogProps) {
  const [controllerId, setControllerId] = useState('')
  const [workingDirectoryId, setWorkingDirectoryId] = useState('')
  const [createWorkflowWorktree, setCreateWorkflowWorktree] = useState(true)
  const [mappings, setMappings] = useState<Record<string, HarnessMapping>>({})
  const [addWorkingDirectoryOpen, setAddWorkingDirectoryOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [baseline, setBaseline] = useState<string | null>(null)

  const unfinishedAiNodes = useMemo(
    () => instance.nodes.filter((node) => node.type === 'AI' && node.status !== 'DONE'),
    [instance.nodes],
  )

  const { data: controllersData } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    fetchPolicy: 'cache-and-network',
  })
  const { data: workingDirectoriesData, refetch: refetchWorkingDirectories } = useQuery<GetVisibleWorkingDirectoriesQuery>(GET_VISIBLE_WORKING_DIRECTORIES, {
    fetchPolicy: 'cache-and-network',
  })
  const { data: capabilitiesData, loading: capabilitiesLoading } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId },
    skip: !controllerId,
  })
  const { data: gitData, loading: gitLoading } = useQuery<DetectGitRepoQuery>(DETECT_GIT_REPO, {
    variables: { controllerId, workingDirectoryId },
    skip: !controllerId || !workingDirectoryId,
  })
  const [continueWorkflowInstance] = useMutation<ContinueWorkflowMutation>(CONTINUE_WORKFLOW_INSTANCE)
  const [createWorkingDirectory] = useMutation<CreateWorkingDirectoryMutation>(CREATE_WORKING_DIRECTORY)

  const onlineControllers = useMemo(
    () => (controllersData?.controllers ?? []).filter((c) => c.status === 'online'),
    [controllersData],
  )
  const availableServerTypes = useMemo(
    () =>
      filterAcpCapabilities(capabilitiesData?.acpCapabilities)
        .filter((c) => c.available && c.type)
        .map((c) => c.type),
    [capabilitiesData],
  )
  const workingDirectories = useMemo(
    () =>
      (workingDirectoriesData?.visibleWorkingDirectories ?? []).filter(
        (w) => w.controllerId === controllerId && w.isEnabled,
      ),
    [workingDirectoriesData, controllerId],
  )
  const isGitRepo = gitData?.detectGitRepo?.isGitRepo ?? false

  // 打开时重置：默认选择第一个在线控制器 + Worktree 默认勾选
  useEffect(() => {
    if (!open) return
    const initialControllerId = onlineControllers[0]?.id ?? ''
    setControllerId(initialControllerId)
    setWorkingDirectoryId('')
    setCreateWorkflowWorktree(true)
    setMappings({})
    setError(null)
    setSubmitting(false)
    setDiscardOpen(false)
    setBaseline(
      JSON.stringify({
        controllerId: initialControllerId,
        workingDirectoryId: '',
        createWorkflowWorktree: true,
        mappings: {},
      }),
    )
    // 仅在打开瞬间按当时列表初始化；在线控制器随查询到达后由下方 effect 兜底
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 查询延迟返回时补充默认控制器（同步基线，避免未操作即被判为脏）
  useEffect(() => {
    if (open && !controllerId && onlineControllers.length > 0) {
      const nextControllerId = onlineControllers[0].id
      setControllerId(nextControllerId)
      setBaseline(
        JSON.stringify({
          controllerId: nextControllerId,
          workingDirectoryId: '',
          createWorkflowWorktree: true,
          mappings: {},
        }),
      )
    }
  }, [open, controllerId, onlineControllers])

  // 能力清单到达后清理已失效的映射覆盖值（原 Harness 不在清单时回落到空，待改选）
  const isDirty =
    open &&
    baseline != null &&
    baseline !==
      JSON.stringify({ controllerId, workingDirectoryId, createWorkflowWorktree, mappings })

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true)
      return
    }
    if (isDirty) {
      setDiscardOpen(true)
      return
    }
    onOpenChange(false)
  }
  useEffect(() => {
    if (availableServerTypes.length === 0) return
    setMappings((prev) => {
      let changed = false
      const next: Record<string, HarnessMapping> = { ...prev }
      for (const [nodeId, mapping] of Object.entries(prev)) {
        if (mapping.acpServerType && !availableServerTypes.includes(mapping.acpServerType)) {
          delete next[nodeId]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [availableServerTypes])

  const mappingOf = (node: WorkflowNodeData): HarnessMapping => {
    const override = mappings[node.id]
    if (override) return override
    const original = node.agentConfig
    if (original?.acpServerType && availableServerTypes.includes(original.acpServerType)) {
      return {
        acpServerType: original.acpServerType,
        modeId: original.modeId ?? '',
        modelId: original.modelId ?? '',
      }
    }
    return EMPTY_MAPPING
  }

  const handleControllerChange = (value: string) => {
    setControllerId(value)
    setWorkingDirectoryId('')
    // 控制器切换：清空全部映射，按新控制器能力重新初始化
    setMappings({})
    setError(null)
  }

  const handleCreateWorkingDirectory = async (path: string) => {
    try {
      const { data } = await createWorkingDirectory({ variables: { input: { controllerId, path } } })
      await refetchWorkingDirectories()
      const newId = data?.createWorkingDirectory?.id
      setAddWorkingDirectoryOpen(false)
      if (newId) setWorkingDirectoryId(newId)
    } catch (err) {
      setAddWorkingDirectoryOpen(false)
      setError(err instanceof Error ? err.message : '创建工作目录失败，请重试')
    }
  }

  const handleBatchApply = (
    selection: AgentConfigSelection,
    options: { onlyUnconfigured: boolean },
  ): number => {
    const next: Record<string, HarnessMapping> = { ...mappings }
    let affectedCount = 0
    for (const node of unfinishedAiNodes) {
      const current = mappingOf(node)
      if (options.onlyUnconfigured && current.acpServerType) continue
      next[node.id] = { ...selection }
      affectedCount += 1
    }
    if (affectedCount > 0) setMappings(next)
    return affectedCount
  }

  const missingHarness = unfinishedAiNodes.some((node) => !mappingOf(node).acpServerType)
  // 非 Git 工作目录：不创建 Worktree（勾选框置灰并展示未勾选），提交强制 false
  const effectiveCreateWorktree = isGitRepo && createWorkflowWorktree
  const canSubmit =
    !submitting &&
    Boolean(controllerId) &&
    Boolean(workingDirectoryId) &&
    !missingHarness

  const handleSubmit = async () => {
    if (!canSubmit) return
    // 每个未完成节点显式提交三元组（空 Mode/Model 用 null 清空），不再依赖服务端「缺省保留」
    const harnessMappings: NodeHarnessMappingInput[] = unfinishedAiNodes.map((node) => {
      const mapping = mappingOf(node)
      return {
        nodeId: node.id,
        acpServerType: mapping.acpServerType,
        modeId: mapping.modeId.trim() || null,
        modelId: mapping.modelId.trim() || null,
      }
    })
    setSubmitting(true)
    setError(null)
    try {
      await continueWorkflowInstance({
        variables: {
          id: instance.id,
          input: {
            controllerId,
            workingDirectoryId,
            createWorkflowWorktree: effectiveCreateWorktree,
            harnessMappings,
          },
        },
        refetchQueries: [
          { query: GET_WORKFLOW_INSTANCE, variables: { id: instance.id } },
          { query: HOME_OVERVIEW },
        ],
      })
      toast.success('工作流已接续到新控制器')
      onOpenChange(false)
    } catch (err) {
      // 服务层文案原样展示，对话框保持打开
      setError(err instanceof Error ? err.message : '接续失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>接续工作流「{instance.name}」</DialogTitle>
          <DialogDescription>
            选择新的控制器与工作目录，将实例迁移到新环境恢复流转。已完成节点与产物会完整保留；
            原控制器上的残留 Worktree 平台不做远程清理，请自行处理。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label>新控制器</Label>
            <Select value={controllerId} onValueChange={(value) => handleControllerChange(value || '')}>
              <SelectTrigger className="w-full" aria-label="新控制器">
                <SelectValue>
                  {controllerId
                    ? onlineControllers.find((c) => c.id === controllerId)?.name || controllerId
                    : '选择在线控制器'}
                </SelectValue>
                <SelectIcon />
              </SelectTrigger>
              <SelectPopup>
                {onlineControllers.length === 0 ? (
                  <SelectItem value="" disabled>
                    暂无在线控制器
                  </SelectItem>
                ) : (
                  onlineControllers.map((controller) => (
                    <SelectItem key={controller.id} value={controller.id}>
                      <SelectItemText>{controller.name}</SelectItemText>
                    </SelectItem>
                  ))
                )}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>工作目录</Label>
            <div className="flex items-center gap-2">
              <Select
                value={workingDirectoryId}
                onValueChange={(value) => setWorkingDirectoryId(value || '')}
              >
                <SelectTrigger className="w-full" aria-label="工作目录">
                  <SelectValue>
                    {workingDirectoryId
                      ? workingDirectories.find((w) => w.id === workingDirectoryId)?.name || workingDirectoryId
                      : '选择工作目录'}
                  </SelectValue>
                  <SelectIcon />
                </SelectTrigger>
                <SelectPopup>
                  {workingDirectories.length === 0 ? (
                    <SelectItem value="" disabled>
                      暂无可用工作目录
                    </SelectItem>
                  ) : (
                    workingDirectories.map((workingDirectory) => (
                      <SelectItem key={workingDirectory.id} value={workingDirectory.id}>
                        <SelectItemText>{workingDirectory.name}</SelectItemText>
                      </SelectItem>
                    ))
                  )}
                </SelectPopup>
              </Select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!controllerId}
                onClick={() => setAddWorkingDirectoryOpen(true)}
              >
                浏览目录新建…
              </Button>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Switch
                id="continue-create-worktree"
                aria-label="创建新 Worktree"
                checked={effectiveCreateWorktree}
                disabled={!workingDirectoryId || !isGitRepo}
                onCheckedChange={(checked) => setCreateWorkflowWorktree(checked === true)}
              />
              <Label htmlFor="continue-create-worktree" className="text-sm">
                在新工作目录创建新 Worktree
              </Label>
            </div>
            {workingDirectoryId && !gitLoading && !isGitRepo && (
              <p className="text-xs text-muted-foreground">
                目标工作目录不是 Git 仓库，将不创建 Worktree 继续接续
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <Label>节点 Harness / Mode / Model 映射</Label>
            <p className="text-xs text-muted-foreground">
              逐一为未完成 AI 节点选择接续后使用的 Harness 与 Mode/Model（原配置可用时默认沿用）。
            </p>
            {unfinishedAiNodes.length === 0 ? (
              <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                当前实例没有未完成的 AI 节点
              </p>
            ) : (
              <>
                <BatchAgentConfigToolbar
                  controllerId={controllerId}
                  availableServerTypes={availableServerTypes}
                  capabilitiesLoading={capabilitiesLoading}
                  targetCount={unfinishedAiNodes.length}
                  onApply={handleBatchApply}
                />
                <div className="space-y-2">
                  {unfinishedAiNodes.map((node) => (
                    <HarnessMappingRow
                      key={node.id}
                      node={node}
                      value={mappingOf(node)}
                      controllerId={controllerId}
                      availableServerTypes={availableServerTypes}
                      onChange={(next) =>
                        setMappings((prev) => ({ ...prev, [node.id]: next }))
                      }
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {error && (
          <div className="shrink-0 rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">{error}</div>
        )}

        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button
            onClick={() => {
              void handleSubmit()
            }}
            disabled={!canSubmit}
          >
            {submitting ? '接续中…' : '确认接续'}
          </Button>
        </DialogFooter>

        <AddWorkingDirectoryDialog
          controllerId={controllerId}
          open={addWorkingDirectoryOpen}
          onOpenChange={setAddWorkingDirectoryOpen}
          onSelect={handleCreateWorkingDirectory}
        />
      </DialogContent>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的改动？"
        description="接续配置有未保存的修改，关闭后这些改动将丢失。"
        confirmLabel="放弃并关闭"
        onConfirm={() => {
          setDiscardOpen(false)
          onOpenChange(false)
        }}
      />
    </Dialog>
  )
}
