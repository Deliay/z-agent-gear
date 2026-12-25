import { useEffect, useRef, useState } from 'react'
import { useQuickJumpRecentVisit } from '../hooks/useQuickJumpRecentVisit';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation } from '@apollo/client/react'
import { toast } from 'sonner'
import {
  GET_WORKFLOW_INSTANCES,
  GET_WORKFLOW_INSTANCE,
  DELETE_WORKFLOW_INSTANCE,
  ARCHIVE_WORKFLOW_INSTANCE,
  RENAME_WORKFLOW_INSTANCE,
  RELEASE_RESOURCE_SCOPE,
  type GetWorkflowInstanceQuery,
  type ReleaseResourceScopeMutation,
  type WorkflowNodeData,
} from '@/graphql/workflow'
import { HOME_OVERVIEW } from '@/graphql/home'
import { useHomeOverview } from '@/stores/homeOverview'
import { GET_ACP_CAPABILITIES } from '@/graphql/queries'
import type { GetAcpCapabilitiesQuery } from '@/graphql/types'
import { useIsMobile } from '@/hooks/useIsMobile'
import { WORKFLOW_NAME_MAX_LENGTH, validateWorkflowName } from '@/lib/workflow-name'
import WorkflowTopBar from '@/components/workflow/WorkflowTopBar'
import WorkflowAlertBanners from '@/components/workflow/WorkflowAlertBanners'
import WorkflowInspectorDrawer from '@/components/workflow/WorkflowInspectorDrawer'
import WorkflowNodeTree from '@/components/workflow/WorkflowNodeTree'
import WorkflowGraphView from '@/components/workflow/WorkflowGraphView'
import EditInstanceNodeDialog from '@/components/workflow/EditInstanceNodeDialog'
import SessionSidePanel from '@/components/workflow/SessionSidePanel'
import NodeDetailDrawer, { type NodeDetailTarget } from '@/components/workflow/NodeDetailDrawer'
import ContinueWorkflowDialog from '@/components/workflow/ContinueWorkflowDialog'
import { pendingApprovalSummary } from '@/components/workflow/pending-approval'
import ResourceScopePanel from '@/components/resource-scope/ResourceScopePanel'
import InheritedScopeBadge from '@/components/resource-scope/InheritedScopeBadge'
import ReleaseResourceScopeDialog from '@/components/resource-scope/ReleaseResourceScopeDialog'
import { subscribeUserEvent } from '@/lib/user-event-bus'
import {
  RESOURCE_SCOPE_POLL_INTERVAL_FAST,
  RESOURCE_SCOPE_POLL_INTERVAL_NORMAL,
  shouldPollScope,
  shouldShowUnreleasedBadge,
} from '@/lib/resource-scope'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'

export default function WorkflowInstancePage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [sideSessionId, setSideSessionId] = useState<string | null>(null)
  // 节点/资源详情抽屉：图表与列表共用，状态提升到页面层（轮询刷新不重置）
  const [detailTarget, setDetailTarget] = useState<NodeDetailTarget | null>(null)
  // 图表模式下的实例资源右侧抽屉（黑板/垃圾桶/关联 PR/追加提示词）
  const [inspectorOpen, setInspectorOpen] = useState(false)
  // 抽屉内「重启节点」：复用实例节点对话框 restartMode（页面级持有，列表视图另有自己的对话框）
  // 唯一节点编辑弹窗目标：编辑（restartMode=false）或重启（restartMode=true）
  const [editTarget, setEditTarget] = useState<{ node: WorkflowNodeData; restartMode: boolean } | null>(null)
  // 接续对话框：列表「接续」入口经 `?continue=1` 深链打开
  const [continueOpen, setContinueOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false)
  const [scopePollFast, setScopePollFast] = useState(false)
  const [deleteWorkflowInstance] = useMutation(DELETE_WORKFLOW_INSTANCE)
  const [archiveWorkflowInstance] = useMutation(ARCHIVE_WORKFLOW_INSTANCE)
  const [renameWorkflowInstance] = useMutation(RENAME_WORKFLOW_INSTANCE)
  const [releaseResourceScope] = useMutation<ReleaseResourceScopeMutation>(RELEASE_RESOURCE_SCOPE, {
    refetchQueries: [{ query: HOME_OVERVIEW }, GET_WORKFLOW_INSTANCES],
  })
  const { refetch: refetchHomeOverview } = useHomeOverview()
  // 改名对话框：名称草稿 + 服务端错误文案（前端校验只提示不替代服务端）
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  // 视图切换：画布（DAG）/列表，localStorage 持久化；未持久化时默认画布（D-07）
  const [viewMode, setViewMode] = useState<'list' | 'graph'>(() => {
    const saved = localStorage.getItem('workflow-view-mode')
    return (saved === 'graph' || saved === 'list') ? saved : 'graph'
  })

  const isMobile = useIsMobile()
  const handleViewModeChange = (mode: 'list' | 'graph') => {
    setViewMode(mode)
    localStorage.setItem('workflow-view-mode', mode)
  }

  const { data, loading, error, refetch } = useQuery<GetWorkflowInstanceQuery>(GET_WORKFLOW_INSTANCE, {
    variables: { id: id ?? '' },
    skip: !id,
    pollInterval: scopePollFast
      ? RESOURCE_SCOPE_POLL_INTERVAL_FAST
      : RESOURCE_SCOPE_POLL_INTERVAL_NORMAL,
    // Apollo v4 默认 notifyOnNetworkStatusChange=true：轮询会反复置 loading，
    // 导致整页卸载成 spinner、打断用户输入；轮询期间保持渲染现有内容。
    notifyOnNetworkStatusChange: false,
  })

  // RELEASING / PROVISIONING 短间隔轮询至终态；其余状态按页面常规 5s 轮询
  const scopeStatus = data?.workflowInstance?.resourceScope?.status
  useEffect(() => {
    setScopePollFast(shouldPollScope(scopeStatus))
  }, [scopeStatus])

  // 待审批感叹号近实时刷新：MainLayout 唯一用户级 SSE 广播 session-interaction 后 refetch（5s 轮询兜底）
  useEffect(() => {
    return subscribeUserEvent('session-interaction', () => {
      void refetch()
    })
  }, [refetch])

  const instance = data?.workflowInstance
  useQuickJumpRecentVisit(
    instance && id
      ? { kind: 'WORKFLOW_INSTANCE', id, title: instance.name, subtitle: null, route: `/workflows/${id}` }
      : null,
  )
  const nodes = instance?.nodes
  const unavailable = Boolean(instance?.unavailableReason)

  // 失败提醒去重集合（按实例隔离）
  const toastedFailedRef = useRef<Set<string>>(new Set())

  // 路由实例标识变化：重置全部浮层与失败提醒去重状态（D6：以 id 重置，不重挂载页面）
  useEffect(() => {
    setDetailTarget(null)
    setSideSessionId(null)
    setInspectorOpen(false)
    setEditTarget(null)
    setContinueOpen(false)
    setRenameOpen(false)
    setRenameDraft('')
    setRenameError(null)
    setDeleteOpen(false)
    setArchiveConfirmOpen(false)
    toastedFailedRef.current.clear()
  }, [id])

  // `?continue=1` 深链：实例不可用时自动打开接续对话框
  useEffect(() => {
    if (searchParams.get('continue') === '1' && instance?.unavailableReason) {
      setContinueOpen(true)
    }
  }, [searchParams, instance?.unavailableReason])

  const handleContinueOpenChange = (open: boolean) => {
    setContinueOpen(open)
    if (!open && searchParams.get('continue') === '1') {
      const next = new URLSearchParams(searchParams)
      next.delete('continue')
      setSearchParams(next, { replace: true })
    }
  }

  // 重启对话框的可用 Harness 列表（与列表视图同源；控制器能力查询可复用缓存）
  const { data: capabilitiesData, loading: capabilitiesLoading } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId: instance?.controllerId ?? '' },
    skip: !instance?.controllerId,
  })
  const availableServerTypes = (capabilitiesData?.acpCapabilities ?? [])
    .filter((c) => c.available && c.type)
    .map((c) => c.type)

  // 失败/重试用尽节点强提醒：toast 每个状态仅一次（轮询会反复返回同一状态；
  // 同一节点先 FAILED 后 RETRY_FAILED 属不同事件，键带 status 保证各自提醒）
  useEffect(() => {
    if (!nodes) return
    for (const node of nodes) {
      if (node.status !== 'FAILED' && node.status !== 'RETRY_FAILED') continue
      // 去重键含失败 episode 维度：`failInfo.at` 每次 fail/retryExhausted 都会刷新；
      // startedAt/retryCount 仅作补充（agent-api 手动重启不更新 startedAt，且会重置 retryCount）
      const toastKey = `${node.id}:${node.status}:${node.failInfo?.at ?? ''}:${node.startedAt ?? ''}:${node.retryCount}`
      if (toastedFailedRef.current.has(toastKey)) continue
      toastedFailedRef.current.add(toastKey)
      toast.error(
        node.status === 'RETRY_FAILED'
          ? `工作流节点「${node.name}」中断自动重试用尽，需要人工介入`
          : `工作流节点「${node.name}」失败，需要人工介入`,
        { duration: 10000 },
      )
    }
  }, [nodes])

  // 查询三态：失败（可重试）/ 首次加载 / 成功但不存在（D13：轮询期间瞬时错误不替换已渲染内容）
  if (error && !instance) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 p-6"
        data-testid="workflow-instance-error"
      >
        <p className="text-sm font-medium text-destructive-text">工作流实例加载失败</p>
        <p className="max-w-md text-center text-xs text-muted-foreground">
          请检查网络或服务状态后重试；本次失败不会被视为实例不存在。
        </p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          重试
        </Button>
      </div>
    )
  }

  if (loading && !instance) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" role="status" aria-label="加载中" />
      </div>
    )
  }

  if (!instance) {
    return (
      <div className="p-6" data-testid="workflow-instance-not-found">
        <p className="text-muted-foreground">工作流实例不存在</p>
      </div>
    )
  }

  const blockedNodes = instance.nodes.filter(
    (node) => node.status === 'FAILED' || node.status === 'RETRY_FAILED',
  )
  const selectedNodeId = detailTarget?.type === 'node' ? detailTarget.nodeId : null
  const sideSessionNode = sideSessionId
    ? instance.nodes.find((node) => node.sessionId === sideSessionId) ?? null
    : null

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await deleteWorkflowInstance({ variables: { id: instance.id } })
      toast.success('工作流实例已删除')
      navigate('/workflows')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败，请重试')
      setDeleting(false)
      setDeleteOpen(false)
    }
  }

  const handleArchive = async (): Promise<boolean> => {
    try {
      await archiveWorkflowInstance({ variables: { id: instance.id, archived: !instance.archived } })
      if (instance.archived) {
        toast.success('已取消归档')
      } else {
        toast.success('工作流实例已归档')
        navigate('/workflows')
      }
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败，请重试')
      return false
    }
  }

  /** 归档入口：取消归档直接执行；归档且仍有未释放资源时先展示提醒弹窗 */
  const handleArchiveRequest = () => {
    if (instance.archived) {
      void handleArchive()
      return
    }
    if (shouldShowUnreleasedBadge(instance.resourceUnreleased)) {
      setArchiveConfirmOpen(true)
      return
    }
    void handleArchive()
  }

  const handleConfirmArchive = async () => {
    const ok = await handleArchive()
    if (ok) setArchiveConfirmOpen(false)
  }

  /**
   * 释放/重试成功后同步刷新详情、侧边栏活跃列表（HOME_OVERVIEW）与归档列表（GET_WORKFLOW_INSTANCES），
   * 确保归档列表无轮询时「资源未释放」标识也能立即收敛。
   */
  const refreshResourceScopeRelated = async () => {
    await Promise.allSettled([
      Promise.resolve(refetch?.()),
      Promise.resolve(refetchHomeOverview?.()),
    ])
  }

  /** 归档提醒弹窗内快捷「立即释放资源」：不自动归档 */
  const handleQuickReleaseResource = async () => {
    try {
      await releaseResourceScope({
        variables: { rootKind: 'WORKFLOW', rootId: instance.id },
      })
      toast.success('已提交资源释放')
      await refreshResourceScopeRelated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '释放失败，请重试')
    }
  }

  /** 打开改名对话框：预填当前名称并清空上次错误 */
  const handleOpenRename = () => {
    setRenameDraft(instance.name)
    setRenameError(null)
    setRenameOpen(true)
  }

  const handleRename = async () => {
    const error = validateWorkflowName(renameDraft)
    if (error) {
      setRenameError(error)
      return
    }
    setRenaming(true)
    setRenameError(null)
    try {
      await renameWorkflowInstance({
        variables: { id: instance.id, name: renameDraft.trim() },
      })
      toast.success('实例名称已更新')
      setRenameOpen(false)
    } catch (err) {
      // 服务端文案原样展示（invalid workflow name / Workflow instance is deleted 等）
      setRenameError(err instanceof Error ? err.message : '重命名失败，请重试')
    } finally {
      setRenaming(false)
    }
  }

  /** 顶栏待审批点击：优先首个待审批人类节点详情，其次待处理交互会话 */
  const handleOpenPendingApproval = () => {
    const summary = pendingApprovalSummary(instance)
    if (summary.firstNodeId) {
      setDetailTarget({ type: 'node', nodeId: summary.firstNodeId })
      return
    }
    if (summary.firstSessionId) setSideSessionId(summary.firstSessionId)
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <WorkflowTopBar
        instance={instance}
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        onOpenRename={handleOpenRename}
        onOpenInspector={() => setInspectorOpen(true)}
        onOpenPendingApproval={handleOpenPendingApproval}
        onArchive={handleArchiveRequest}
        onOpenDelete={() => setDeleteOpen(true)}
        onOpenResourceScope={() => {
          document
            .getElementById('workflow-resource-scope-anchor')
            ?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }}
      />

      <WorkflowAlertBanners
        instance={instance}
        blockedNodes={blockedNodes}
        onOpenContinue={() => handleContinueOpenChange(true)}
        onSelectNode={(nodeId) => setDetailTarget({ type: 'node', nodeId })}
        onOpenSession={(node) => {
          if (node.sessionId) setSideSessionId(node.sessionId)
        }}
        onRestartNode={unavailable ? undefined : (node) => setEditTarget({ node, restartMode: true })}
      />

      {instance.resourceScopeRelation === 'INHERITED' ? (
        instance.resourceScope && (
          <div className="shrink-0 px-4 pt-3 md:px-6">
            <InheritedScopeBadge scope={instance.resourceScope} />
          </div>
        )
      ) : instance.resourceScope ? (
        <div
          id="workflow-resource-scope-anchor"
          data-testid="workflow-resource-scope-section"
          className="shrink-0 scroll-mt-2 px-4 pt-3 md:px-6"
        >
          <ResourceScopePanel
            rootKind="WORKFLOW"
            rootId={instance.id}
            scope={instance.resourceScope}
            resourceUnreleased={instance.resourceUnreleased}
            refetchQueries={[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]}
            onScopeUpdated={() => {
              void refreshResourceScopeRelated()
            }}
          />
        </div>
      ) : null}

      {viewMode === 'graph' && !isMobile ? (
        <div className="min-h-0 min-w-0 flex-1 p-4 md:p-6">
          <WorkflowGraphView
            instance={instance}
            unavailable={unavailable}
            selectedNodeId={selectedNodeId}
            onOpenDetail={setDetailTarget}
            onOpenSession={setSideSessionId}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
          <div className="mx-auto w-full max-w-5xl min-w-0">
            <WorkflowNodeTree
              instance={instance}
              unavailable={unavailable}
              onOpenSession={setSideSessionId}
              pullRequestLinks={instance.pullRequestLinks}
              onOpenDetail={(nodeId) => setDetailTarget({ type: 'node', nodeId })}
              pendingInteractionSessionIds={instance.pendingInteractionSessionIds ?? []}
              onEditNode={(node, restartMode = false) => setEditTarget({ node, restartMode })}
            />
          </div>
        </div>
      )}

      <WorkflowInspectorDrawer
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        instance={instance}
      />

      <NodeDetailDrawer
        open={detailTarget != null}
        onOpenChange={(open) => {
          if (!open) setDetailTarget(null)
        }}
        instance={instance}
        unavailable={unavailable}
        target={detailTarget}
        onOpenSession={(sessionId) => setSideSessionId(sessionId)}
        onRestartNode={(node) => setEditTarget({ node, restartMode: true })}
        onEditNode={(node) => setEditTarget({ node, restartMode: false })}
      />

      {editTarget && (
        <EditInstanceNodeDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditTarget(null)
          }}
          instanceId={instance.id}
          node={editTarget.node}
          controllerId={instance.controllerId}
          availableServerTypes={availableServerTypes}
          capabilitiesLoading={capabilitiesLoading}
          restartMode={editTarget.restartMode}
        />
      )}

      <SessionSidePanel
        sessionId={sideSessionId}
        nodeName={sideSessionNode?.name}
        nodeStatus={sideSessionNode?.status}
        onClose={() => setSideSessionId(null)}
      />

      {continueOpen && (
        <ContinueWorkflowDialog
          open={continueOpen}
          onOpenChange={handleContinueOpenChange}
          instance={instance}
        />
      )}

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名实例</DialogTitle>
            <DialogDescription>
              新名称将同步展示在工作流列表与详情页；trim 后需为 1~
              {WORKFLOW_NAME_MAX_LENGTH} 个字符。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="workflow-rename-input" className="text-xs text-muted-foreground">
              实例名称
            </label>
            <Input
              id="workflow-rename-input"
              aria-label="实例名称"
              value={renameDraft}
              aria-invalid={renameError != null || validateWorkflowName(renameDraft) != null}
              onChange={(event) => {
                setRenameDraft(event.target.value)
                setRenameError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !renaming && !validateWorkflowName(renameDraft)) {
                  void handleRename()
                }
              }}
            />
            {(renameError ?? validateWorkflowName(renameDraft)) && (
              <p className="text-xs text-destructive-text">
                {renameError ?? validateWorkflowName(renameDraft)}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameOpen(false)} disabled={renaming}>
              取消
            </Button>
            <Button onClick={handleRename} disabled={renaming || validateWorkflowName(renameDraft) != null}>
              {renaming ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReleaseResourceScopeDialog
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        resourceLabel="工作流"
        resourceName={instance.name}
        resourceUnreleased={shouldShowUnreleasedBadge(instance.resourceUnreleased)}
        onReleaseResource={handleQuickReleaseResource}
        onConfirm={handleConfirmArchive}
      />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除工作流实例「{instance.name}」？</DialogTitle>
            <DialogDescription>
              删除将停止流程运转，并删除全部节点会话（含进行中的 AI 会话与 worktree）。
              若该实例为根进程域所有者，删除时还会自动触发整体资源释放（平台侧会话/端口映射与控制器进程域），
              释放失败不阻塞删除并保留可重试状态。
              实例数据会保留为已删除标记，不再出现在列表中，且无法继续流转。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              取消
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting ? '删除中…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
