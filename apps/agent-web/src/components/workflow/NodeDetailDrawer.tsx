import { useEffect, useRef, useState } from 'react'
import { Ban, Check, ChevronDown, ChevronRight, Clock, ExternalLink, FileText, GitPullRequest, MessageSquare, Pencil, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import MarkdownContent from '@/components/session/MarkdownContent'
import { artifactsOf } from '@/lib/artifact-owners'
import { formatShortDateTime } from '@/lib/format'
import { harnessLabel } from '@/lib/harness-labels'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'
import {
  NODE_TYPE_LABELS,
  failSourceText,
  formatQueuedAt,
  nodeStatusVisual,
  retryProgressText,
  workflowNodeQueueText,
} from './WorkflowNodeTreeConstants'
import { useFailNodeAction } from '@/hooks/useFailNodeAction'
import HumanNodeActions from './HumanNodeActions'
import { buildResourceOwnership, type GraphResource } from './graph/graph-layout'

export type NodeDetailTarget =
  | { type: 'node'; nodeId: string; focus?: 'approval' }
  | { type: 'resource'; resource: GraphResource }

interface NodeDetailDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  instance: WorkflowInstanceData
  target: NodeDetailTarget | null
  /** 实例不可用（控制器离线/已删除）：禁用流转类操作 */
  unavailable?: boolean
  onOpenSession?: (sessionId: string) => void
  /** 重启节点（与列表视图同源：交给页面级 EditInstanceNodeDialog restartMode） */
  onRestartNode?: (node: WorkflowNodeData) => void
  /** 编辑未开始节点（页面级唯一编辑弹窗） */
  onEditNode?: (node: WorkflowNodeData) => void
}

function MetaCard({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card/70 p-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 min-w-0 truncate text-xs font-medium text-foreground">{value}</div>
    </div>
  )
}

function NodeDetail({ instance, node, onRestartNode, onEditNode, unavailable = false, focusApproval = false }: {
  instance: WorkflowInstanceData
  node: WorkflowNodeData
  onRestartNode?: (node: WorkflowNodeData) => void
  onEditNode?: (node: WorkflowNodeData) => void
  unavailable?: boolean
  focusApproval?: boolean
}) {
  const [configOpen, setConfigOpen] = useState(false)
  const nodeArtifacts = artifactsOf(node, instance.blackboard)
  const nodeLinks = instance.pullRequestLinks.filter((link) => link.nodeId === node.id)
  // 追加提示词与卡片 ResourceChip 同源（单执行中节点归属），保证「+N → 抽屉完整列表」
  const nodePrompts = (buildResourceOwnership(instance).byNode.get(node.id) ?? []).filter(
    (resource) => resource.kind === 'prompt',
  )
  const actionable =
    node.type === 'HUMAN' &&
    (node.status === 'READY' || node.status === 'RUNNING' || node.status === 'REWORK')
  const approvalRef = useRef<HTMLElement | null>(null)

  // 「去审批」入口：打开抽屉后滚动至审批区并聚焦结论输入（NodeDetailTarget.focus='approval'）
  useEffect(() => {
    if (!focusApproval || !actionable) return
    // 双帧延迟：等抽屉打开动画与 Radix 默认聚焦完成后再聚焦结论输入，避免被抢焦点
    let frame = 0
    let cancelled = false
    const focusApprovalInput = () => {
      if (cancelled) return
      const section = approvalRef.current
      if (!section) return
      if (typeof section.scrollIntoView === 'function') {
        section.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }
      section.querySelector<HTMLTextAreaElement>('[data-testid="human-node-input"]')?.focus()
    }
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(focusApprovalInput)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [focusApproval, actionable, node.id])

  const canRestart =
    node.type === 'AI' &&
    (node.status === 'RUNNING' ||
      node.status === 'REWORK' ||
      node.status === 'FAILED' ||
      node.status === 'RETRY_FAILED')
  // 未开始：初始化/等待且尚未真正开始执行（沿用既有实例不变量，不新增状态语义）
  const nodeNotStarted =
    (node.status === 'INITIALIZING' || node.status === 'READY') && node.startedAt == null
  const retryProgress = retryProgressText(node)
  const failAction = useFailNodeAction({ instanceId: instance.id, node })
  const statusVisual = nodeStatusVisual(node.status, node.type)
  const prDiffSynced = nodeLinks.some(
    (link) => Boolean(link.lastSyncedCommitSha) || Boolean(link.lastSyncAt),
  )
  const syncedSha = nodeLinks.find((link) => link.lastSyncedCommitSha)?.lastSyncedCommitSha ?? null
  const startedAt = formatShortDateTime(node.startedAt)
  const reworkedAt = formatShortDateTime(node.reworkedAt)
  const prompts = node.prompts ?? []
  const hasAgentConfig = node.agentConfig != null
  const configEmpty = prompts.length === 0 && !hasAgentConfig

  return (
    <div className="min-w-0 space-y-4">
      {/* 1. 顶部状态与快捷操作栏 */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
          {NODE_TYPE_LABELS[node.type]}
        </span>
        <span
          data-testid="drawer-node-status"
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusVisual.badge}`}
        >
          {workflowNodeQueueText(node)}
        </span>
        {node.reworkCount > 0 && (
          <span className="inline-flex items-center gap-0.5 rounded bg-warning/15 px-1.5 py-0.5 text-xs tabular-nums text-warning-text">
            <RotateCcw className="size-3" />
            返工 {node.reworkCount} 次
          </span>
        )}
        {canRestart && onRestartNode && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => onRestartNode(node)}
            disabled={unavailable}
            title={unavailable ? '实例不可用，请先接续' : undefined}
          >
            <RefreshCw className="size-3" />
            重启节点
          </Button>
        )}
        {nodeNotStarted && onEditNode && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => onEditNode(node)}
            disabled={unavailable}
            title={unavailable ? '实例不可用，请先接续' : undefined}
          >
            <Pencil className="size-3" />
            编辑节点
          </Button>
        )}
        {failAction.canFail && (
          <Button
            size="xs"
            variant="destructive"
            onClick={failAction.request}
            disabled={unavailable}
            title={unavailable ? '实例不可用，请先接续' : undefined}
          >
            <Ban className="size-3" />
            立即失败
          </Button>
        )}
      </div>

      {/* 2. 排队中节点信息（等待控制器并发名额；无人工操作入口） */}
      {node.status === 'QUEUED' && (
        <section
          data-testid="drawer-queue-section"
          className="min-w-0 space-y-2 rounded-lg border border-dashed border-info/60 bg-card p-3"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium text-info-text">
            <Clock className="size-3.5 shrink-0" />
            <span>排队中</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <MetaCard
              label="当前排位"
              value={
                <span data-testid="drawer-queue-position" className="tabular-nums">
                  {typeof node.queuePosition === 'number' && node.queuePosition > 0
                    ? `第 ${node.queuePosition} 位`
                    : '排队中'}
                </span>
              }
            />
            <MetaCard
              label="进入排队时间"
              value={
                <span
                  data-testid="drawer-queue-at"
                  className="tabular-nums"
                  title={node.queuedAt ?? undefined}
                >
                  {formatQueuedAt(node.queuedAt) ?? '—'}
                </span>
              }
            />
          </div>
          <p data-testid="drawer-queue-reason" className="text-xs wrap-anywhere text-muted-foreground">
            等待控制器并发名额
          </p>
        </section>
      )}

      {/* 2. 人类节点审批/打回前置（Signal Amber 裁决卡片） */}
      {actionable && (
        <section
          ref={approvalRef}
          data-testid="drawer-human-actions-section"
          className="rounded-[10px] border border-warning/40 bg-warning/10 p-3.5"
        >
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-warning-text">
            <ShieldAlert className="size-4 shrink-0" />
            <span>需要操作者裁决</span>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">
            阻断式检查点 · 确认后工作流将继续流转
          </p>
          <HumanNodeActions
            instanceId={instance.id}
            node={node}
            disabled={unavailable}
            approveLabel="批准并继续"
            rejectLabel="打回重做"
            stacked
            autoFocus={focusApproval}
          />
        </section>
      )}

      {/* 3. 关联 Pull Request 前置（规范 §6-D） */}
      {nodeLinks.length > 0 && (
        <section data-testid="drawer-pr-section" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-muted-foreground">关联 Pull Request</div>
            <span
              data-testid="drawer-pr-diff-sync"
              title={
                prDiffSynced
                  ? `已拉取差异${syncedSha ? ` · commit ${syncedSha.slice(0, 7)}` : ''}`
                  : '尚未拉取差异数据'
              }
              className={`inline-flex shrink-0 items-center gap-1 text-xs ${prDiffSynced ? 'text-success-text' : 'text-muted-foreground'}`}
            >
              {prDiffSynced && <Check className="size-3 shrink-0" />}
              {prDiffSynced ? '已拉取差异' : '差异未同步'}
            </span>
          </div>
          {nodeLinks.map((link) => (
            <div key={`${link.nodeId}-${link.pullRequestId}`} className="min-w-0 rounded-[10px] border border-border bg-card p-3">
              {/* 差异统计（+N/−N / 文件数）契约暂未提供：数据缺失时降级不渲染，禁止伪造 */}
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
                  <GitPullRequest className="size-3.5 shrink-0 text-primary" />
                  {link.pullRequestId}
                </span>
                {link.prUrl && (
                  <a
                    href={link.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/15"
                  >
                    <ExternalLink className="size-3 shrink-0" />
                    查看 PR
                  </a>
                )}
              </div>
              {link.checkRunUrl && (
                <div className="mt-1.5 min-w-0 break-all text-xs text-muted-foreground">
                  检查项：
                  <a
                    href={link.checkRunUrl}
                    target="_blank"
                    rel="noreferrer"
                    title={
                      link.lastSyncedCommitSha
                        ? `检查项 · commit ${link.lastSyncedCommitSha.slice(0, 7)}`
                        : '检查项'
                    }
                    className="text-primary hover:underline"
                  >
                    检查项
                  </a>
                  {link.lastSyncedCommitSha && (
                    <> · commit {link.lastSyncedCommitSha.slice(0, 7)}</>
                  )}
                </div>
              )}
              {link.lastSyncAt && formatShortDateTime(link.lastSyncAt) && (
                <div
                  className="mt-1 text-xs tabular-nums text-muted-foreground"
                  title={link.lastSyncAt}
                >
                  最近同步：{formatShortDateTime(link.lastSyncAt)}
                </div>
              )}
              {link.lastSyncError && (
                <div className="mt-1 break-all text-xs text-destructive-text">{link.lastSyncError}</div>
              )}
            </div>
          ))}
        </section>
      )}

      {/* 4. 节点产物列表（产出工件；节点 DONE = 工件已被采纳，展示「已验证」徽标） */}
      {nodeArtifacts.length > 0 && (
        <section data-testid="drawer-artifacts-section" className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium tabular-nums text-muted-foreground">
              产出工件（{nodeArtifacts.length}）
            </div>
            {node.status === 'DONE' && (
              <span
                data-testid="drawer-artifact-verified"
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-1.5 py-0.5 text-xs font-medium text-success-text"
              >
                <Check className="size-3 shrink-0" />
                已验证
              </span>
            )}
          </div>
          <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
            {nodeArtifacts.map((artifact) => (
              <div key={artifact.title} className="min-w-0 p-3">
                <div className="mb-1 flex items-center gap-1.5 text-xs wrap-anywhere font-medium text-foreground">
                  <FileText className="size-3.5 shrink-0 text-primary" />
                  <span>{artifact.title}</span>
                </div>
                <div className="min-w-0 text-xs text-muted-foreground">
                  <MarkdownContent content={artifact.value} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 5. 追加提示词（与卡片「+N」同源，点击 +N 后在此查看完整列表） */}
      {nodePrompts.length > 0 && (
        <section
          data-testid="drawer-prompts-section"
          className="space-y-2 border-t border-border pt-3"
        >
          <div className="text-xs font-medium tabular-nums text-muted-foreground">
            追加提示词（{nodePrompts.length}）
          </div>
          <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
            {nodePrompts.map((prompt) => (
              <div key={prompt.id} data-testid={`drawer-prompt-${prompt.title}`} className="min-w-0 p-3">
                <div className="mb-1 flex items-center gap-1.5 text-xs wrap-anywhere font-medium text-foreground">
                  <MessageSquare className="size-3.5 shrink-0 text-primary" />
                  <span>{prompt.title}</span>
                </div>
                <p className="min-w-0 whitespace-pre-wrap break-all text-xs text-muted-foreground">
                  {prompt.value}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 6. 提示词与 Agent 配置（折叠阅读；未配置给明确空态） */}
      <section data-testid="drawer-node-config-section" className="space-y-2 border-t border-border pt-3">
        <button
          type="button"
          aria-expanded={configOpen}
          aria-label={`${configOpen ? '折叠' : '展开'} 提示词与 Agent 配置`}
          onClick={() => setConfigOpen((prev) => !prev)}
          className="flex w-full items-center gap-1.5 text-left text-xs font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {configOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <span>提示词与 Agent 配置</span>
        </button>
        {configOpen && (
          <div className="space-y-2 rounded-lg border border-border bg-card/70 p-2.5">
            {configEmpty ? (
              <p className="text-xs text-muted-foreground">未配置提示词与 Agent 配置</p>
            ) : (
              <>
                {prompts.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs text-muted-foreground">提示词（{prompts.length}）</div>
                    {prompts.map((prompt, index) => (
                      <p key={index} className="text-xs wrap-anywhere text-foreground">
                        {prompt}
                      </p>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <MetaCard
                    label="Harness"
                    value={node.agentConfig?.acpServerType
                      ? harnessLabel(node.agentConfig.acpServerType)
                      : '未配置'}
                  />
                  <MetaCard label="模型" value={node.agentConfig?.modelId || '未配置'} />
                  <MetaCard
                    label="初始化新 Worktree"
                    value={node.agentConfig?.initNewWorktree ? '是' : '否'}
                  />
                  <MetaCard label="需要 Worktree 隔离" value={node.requiresWorktree ? '是' : '否'} />
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* 7. 节点元数据与异常说明 */}
      <section className="space-y-2.5 border-t border-border pt-3">
        <div className="text-xs font-medium text-muted-foreground">节点元数据</div>
        <div className="grid grid-cols-2 gap-2">
          <MetaCard label="阶段" value={node.stage} />
          {startedAt && (
            <MetaCard
              label="开始时间"
              value={<span className="tabular-nums" title={node.startedAt ?? undefined}>{startedAt}</span>}
            />
          )}
          {reworkedAt && (
            <MetaCard
              label="最近返工"
              value={<span className="tabular-nums" title={node.reworkedAt ?? undefined}>{reworkedAt}</span>}
            />
          )}
          {retryProgress && <MetaCard label="自动重试" value={<span className="tabular-nums">{retryProgress}</span>} />}
        </div>
        {node.description && (
          <div className="rounded-lg border border-border bg-card/70 p-2.5 text-xs wrap-anywhere text-foreground">
            <div className="mb-0.5 text-xs text-muted-foreground">说明</div>
            {node.description}
          </div>
        )}

        {node.rejectInfo && node.status === 'REJECT' && (
          <div className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs wrap-anywhere text-destructive-text">
            打回理由：{node.rejectInfo.reason}
          </div>
        )}
        {node.failInfo && (node.status === 'FAILED' || node.status === 'RETRY_FAILED') && (
          <div className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs wrap-anywhere text-destructive-text">
            <div>
              {node.status === 'RETRY_FAILED' ? '重试失败原因' : '失败原因'}：{node.failInfo.reason}
            </div>
            <div data-testid="drawer-fail-source">失败来源：{failSourceText(node.failInfo.source)}</div>
          </div>
        )}
      </section>

      {failAction.canFail && (
        <ConfirmDialog
          open={failAction.open}
          onOpenChange={failAction.setOpen}
          title="立即失败"
          description={failAction.description}
          confirmLabel="确认失败"
          loading={failAction.submitting}
          onConfirm={failAction.confirm}
        />
      )}
    </div>
  )
}

function ResourceDetail({ resource }: { resource: GraphResource }) {
  if (resource.kind === 'pr') {
    return (
      <div className="min-w-0 space-y-2">
        <div className="text-xs font-medium text-foreground">{resource.title}</div>
        {resource.url && (
          <a
            href={resource.url}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 items-center gap-1 break-all text-xs text-primary hover:underline"
          >
            <ExternalLink className="size-3 shrink-0" />
            {resource.url}
          </a>
        )}
        {resource.checkRunUrl && (
          <div className="min-w-0 break-all text-xs text-muted-foreground">
            检查项：
            <a
              href={resource.checkRunUrl}
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              {resource.checkRunUrl}
            </a>
          </div>
        )}
      </div>
    )
  }

  if (resource.kind === 'prompt') {
    return (
      <div className="min-w-0 space-y-2">
        <div className="break-all text-xs font-medium text-foreground">{resource.title}</div>
        {/* 追加提示词可能来自外部审核意见：按普通文本渲染，不解析 Markdown */}
        <p className="min-w-0 whitespace-pre-wrap break-all text-xs text-muted-foreground">
          {resource.value}
        </p>
      </div>
    )
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="break-all text-xs font-medium text-foreground">{resource.title}</div>
      <div className="min-w-0 text-xs text-muted-foreground">
        <MarkdownContent content={resource.value ?? ''} />
      </div>
    </div>
  )
}

/** 节点 / 资源详情抽屉（图表模式与列表视图共用；关闭后视图位置不变） */
export default function NodeDetailDrawer({
  open,
  onOpenChange,
  instance,
  target,
  unavailable = false,
  onOpenSession,
  onRestartNode,
  onEditNode,
}: NodeDetailDrawerProps) {
  const node = target?.type === 'node' ? instance.nodes.find((item) => item.id === target.nodeId) ?? null : null

  const title =
    target?.type === 'node'
      ? node?.name ?? '节点详情'
      : target?.type === 'resource'
        ? target.resource.title
        : '详情'
  const description =
    target?.type === 'node'
      ? node
        ? `${node.stage} · ${workflowNodeQueueText(node)}`
        : '节点不存在'
      : target?.type === 'resource'
        ? target.resource.kind === 'pr'
          ? '关联 Pull Request'
          : target.resource.kind === 'prompt'
            ? '追加提示词'
            : '黑板产物'
        : undefined

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        data-testid="node-detail-drawer"
        className="w-full gap-0 border-l border-border bg-sidebar p-0 sm:max-w-lg"
      >
        <SheetHeader className="border-b border-border px-4 py-3.5">
          <SheetTitle className="break-all">{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4">
          {target?.type === 'node' && node && (
            <NodeDetail
              instance={instance}
              node={node}
              unavailable={unavailable}
              onRestartNode={onRestartNode}
              onEditNode={onEditNode}
              focusApproval={target.focus === 'approval'}
            />
          )}
          {target?.type === 'node' && !node && (
            <p className="text-xs text-muted-foreground">节点不存在或已被删除</p>
          )}
          {target?.type === 'resource' && <ResourceDetail resource={target.resource} />}
        </div>
        {target?.type === 'node' && node?.sessionId && onOpenSession && (
          <SheetFooter className="border-t border-border bg-sidebar px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-center gap-1.5 bg-card"
              onClick={() => onOpenSession(node.sessionId!)}
            >
              <MessageSquare className="size-3.5" />
              <span>打开节点会话与日志</span>
              <ExternalLink className="size-3 opacity-70" />
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
