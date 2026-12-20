import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { GET_WORKING_DIRECTORIES } from '@/graphql/queries'
import type { WorkingDirectoryData, GetWorkingDirectoriesQuery } from '@/graphql/types'
import {
  DELETE_CONFIGURED_WORKFLOW,
  REPO_WORKFLOW_TEMPLATES,
  type ConfiguredWorkflowData,
  type RepoWorkflowTemplateData,
} from '@/graphql/workflow'
import { HOME_OVERVIEW } from '@/graphql/home'
import { useHomeOverview } from '@/stores/homeOverview'
import { isRepoTemplateScanSupported } from '@/lib/repo-workflow'
import { workflowIsolationPreferenceLabel } from '@/lib/resource-scope'
import ConfigureRepoWorkflowDialog from '@/components/workflow/ConfigureRepoWorkflowDialog'
import ConfigureWorkflowDialog from '@/components/workflow/ConfigureWorkflowDialog'

interface RepoWorkflowTemplatesQuery {
  repoWorkflowTemplates: RepoWorkflowTemplateData[]
}

export interface RepoWorkflowSectionProps {
  controllerId: string
  /** 控制器类型：cloud / local（文案与门禁按类型判定，cloudHost 为空时不误判为本地） */
  controllerType?: string | null
  /** 控制器上报版本（agent-gear 2.18.0 起支持项目模板扫描） */
  controllerVersion?: string | null
  /** 本地控制器连接态（非 cloud 时用于「在线才可检测」判定） */
  controllerStatus?: string | null
  /** 云容器运行态（type=cloud 时传入；本地控制器为 null） */
  cloudHost?: {
    status: string
    deletedAt?: string | null
    defaultWorkingDirectory?: string | null
  } | null
  /** 配置/删除后通知父级刷新 */
  onChanged?: () => void
}

/**
 * 控制器配置页「工作流」区块（云容器 / 本地控制器统一）：
 * 工作目录选择 → 扫描仓库 `.zag/workflow/templates/*.json` → 模板列表（合法可配置、不合法标示原因）→
 * 已配置的项目来源工作流列表（sourceKind=REPO，展示来源路径与优先执行模式，可编辑/删除）。
 */
export default function RepoWorkflowSection({
  controllerId,
  controllerType,
  controllerVersion,
  controllerStatus,
  cloudHost,
  onChanged,
}: RepoWorkflowSectionProps) {
  const [workingDirectoryId, setWorkingDirectoryId] = useState<string>('')
  const [configureTemplate, setConfigureTemplate] = useState<RepoWorkflowTemplateData | null>(null)
  const [configureOpen, setConfigureOpen] = useState(false)
  const [editingWorkflow, setEditingWorkflow] = useState<ConfiguredWorkflowData | null>(null)

  // 类型优先（已删除云容器 cloudHost=null 时仍按云文案）；旧调用方未传类型时回退 cloudHost 存在性
  const isCloud = controllerType ? controllerType === 'cloud' : Boolean(cloudHost)
  const running = isCloud
    ? Boolean(cloudHost && cloudHost.status === 'RUNNING' && !cloudHost.deletedAt)
    : controllerStatus === 'online'
  const versionSupported = isRepoTemplateScanSupported(controllerVersion)

  const { data: workingDirectoriesData, loading: workingDirectoriesLoading } = useQuery<GetWorkingDirectoriesQuery>(
    GET_WORKING_DIRECTORIES,
    { variables: { controllerId } },
  )
  const workingDirectories = useMemo(
    () => workingDirectoriesData?.workingDirectories ?? [],
    [workingDirectoriesData],
  )
  // 本地控制器只允许选/扫启用工作目录（云容器保持现状口径：#613 Phase 2）
  const selectableWorkingDirectories = useMemo(
    () => (isCloud ? workingDirectories : workingDirectories.filter((workingDirectory) => workingDirectory.isEnabled !== false)),
    [workingDirectories, isCloud],
  )

  // 默认匹配云容器 defaultWorkingDirectory；未命中回退第一个启用工作目录（本地按启用过滤）
  useEffect(() => {
    if (selectableWorkingDirectories.length === 0) {
      setWorkingDirectoryId('')
      return
    }
    if (workingDirectoryId && selectableWorkingDirectories.some((workingDirectory) => workingDirectory.id === workingDirectoryId)) return
    const preferred = cloudHost?.defaultWorkingDirectory
      ? selectableWorkingDirectories.find((workingDirectory) => workingDirectory.path === cloudHost.defaultWorkingDirectory)
      : undefined
    setWorkingDirectoryId((preferred ?? selectableWorkingDirectories[0]).id)
  }, [selectableWorkingDirectories, workingDirectoryId, cloudHost?.defaultWorkingDirectory])

  const scanEnabled = running && versionSupported && Boolean(workingDirectoryId)
  const {
    data: templatesData,
    loading: templatesLoading,
    refetch: refetchTemplates,
  } = useQuery<RepoWorkflowTemplatesQuery>(REPO_WORKFLOW_TEMPLATES, {
    variables: { workingDirectoryId },
    skip: !scanEnabled,
    fetchPolicy: 'cache-and-network',
  })

  const { data: homeData, refetch: refetchHome } = useHomeOverview()
  const [deleteConfigured] = useMutation(DELETE_CONFIGURED_WORKFLOW)

  const repoWorkflows: ConfiguredWorkflowData[] = useMemo(
    () =>
      (homeData?.configuredWorkflows ?? []).filter(
        (w) => w.sourceKind === 'REPO' && w.controllerId === controllerId,
      ),
    [homeData, controllerId],
  )

  const templates = templatesData?.repoWorkflowTemplates ?? []

  const handleDelete = async (workflow: ConfiguredWorkflowData) => {
    if (!window.confirm(`确定要删除已配置工作流「${workflow.name}」吗？`)) return
    try {
      await deleteConfigured({
        variables: { id: workflow.id },
        refetchQueries: [{ query: HOME_OVERVIEW }],
      })
      await refetchHome()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败，请重试')
    }
  }

  const openConfigure = (template: RepoWorkflowTemplateData) => {
    setConfigureTemplate(template)
    setConfigureOpen(true)
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="repo-workflow-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          读取项目仓库 <code>.zag/workflow/templates/</code> 下的 JSON 工作流模板。
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!scanEnabled || templatesLoading}
          onClick={() => void refetchTemplates()}
        >
          <RefreshCw className="size-3.5" />
          重新检测
        </Button>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs text-muted-foreground" htmlFor="repo-workflow-working-directory">
          工作目录
        </label>
        <select
          id="repo-workflow-working-directory"
          aria-label="工作目录"
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
          value={workingDirectoryId}
          onChange={(e) => setWorkingDirectoryId(e.target.value)}
          disabled={selectableWorkingDirectories.length === 0}
        >
          {selectableWorkingDirectories.length === 0 ? (
            <option value="">暂无工作目录</option>
          ) : (
            selectableWorkingDirectories.map((workingDirectory: WorkingDirectoryData) => (
              <option key={workingDirectory.id} value={workingDirectory.id}>
                {workingDirectory.name}（{workingDirectory.path}）
              </option>
            ))
          )}
        </select>
      </div>

      {!running ? (
        <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {isCloud ? '云容器运行中才可检测与配置' : '本地控制器在线才可检测与配置'}
        </div>
      ) : !versionSupported ? (
        <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {isCloud ? '升级云容器工作组件后可检测项目模板' : '升级本地控制器 agent-gear 后可检测项目模板'}
        </div>
      ) : (
        <div className="space-y-2" data-testid="repo-workflow-templates">
          {workingDirectoriesLoading || templatesLoading ? (
            <div className="text-sm text-muted-foreground">检测中...</div>
          ) : templates.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              未检测到项目工作流模板
            </div>
          ) : (
            templates.map((template) => (
              <div
                key={template.fileName}
                className={`rounded-lg border p-3 ${template.valid ? '' : 'opacity-60'}`}
                data-testid={`repo-template-${template.fileName}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{template.name ?? template.fileName}</span>
                  <Badge variant="outline">{template.fileName}</Badge>
                  {template.nodeCount != null && (
                    <span className="text-xs text-muted-foreground">{template.nodeCount} 个节点</span>
                  )}
                  {template.valid && (
                    <Button
                      size="sm"
                      className="ml-auto"
                      onClick={() => openConfigure(template)}
                    >
                      配置
                    </Button>
                  )}
                </div>
                {!template.valid && template.errors[0] && (
                  <p className="mt-1 text-xs text-destructive-text">{template.errors[0]}</p>
                )}
              </div>
            ))
          )}
        </div>
      )}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">已配置工作流（项目）</h3>
        {repoWorkflows.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            暂无项目来源的已配置工作流
          </div>
        ) : (
          repoWorkflows.map((workflow) => (
            <div
              key={workflow.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border p-3"
              data-testid={`repo-configured-${workflow.id}`}
            >
              <span className="font-medium">{workflow.name}</span>
              <Badge variant="outline">项目模板</Badge>
              <Badge variant="secondary">
                {workflowIsolationPreferenceLabel(workflow.preferredIsolationMode)}
              </Badge>
              {workflow.sourceRepoPath && (
                <span className="min-w-0 break-all text-xs text-muted-foreground">
                  {workflow.sourceRepoPath}
                </span>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditingWorkflow(workflow)}
                >
                  编辑
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive-text"
                  onClick={() => void handleDelete(workflow)}
                >
                  删除
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <ConfigureRepoWorkflowDialog
        open={configureOpen}
        onOpenChange={setConfigureOpen}
        workingDirectoryId={workingDirectoryId}
        controllerId={controllerId}
        template={configureTemplate}
        onConfigured={() => {
          void refetchHome()
          onChanged?.()
        }}
      />

      <ConfigureWorkflowDialog
        open={editingWorkflow != null}
        onOpenChange={(open) => {
          if (!open) setEditingWorkflow(null)
        }}
        editing={editingWorkflow}
        onSaved={() => {
          void refetchHome()
          onChanged?.()
        }}
      />
    </div>
  )
}
