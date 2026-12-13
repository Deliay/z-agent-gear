import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectPopup,
  SelectItem,
  SelectItemText,
} from '@/components/ui/select'
import { useAcpServerOptions } from '@/hooks/useAcpServerOptions'
import type { WorkflowNodeType, WorkflowNodeSessionBehavior } from '@/graphql/workflow'
import {
  agentConfigSummary,
  applyAgentConfigBatch,
  createEmptyNode,
  emptyAgentConfig,
  type EditableNode,
  type AgentConfigForm,
  type AgentConfigSelection,
  type SessionBehaviorForm,
} from './template-validation'
import AgentOptionField from './AgentOptionField'
import BatchAgentConfigToolbar from './BatchAgentConfigToolbar'
import { Plus, Trash2, ChevronDown, ChevronRight, GripVertical, RefreshCw } from 'lucide-react'

const NODE_TYPE_LABELS: Record<WorkflowNodeType, string> = {
  HUMAN: '人类',
  AI: 'AI',
  FLAG: '旗帜',
}

const NODE_TYPE_ORDER: WorkflowNodeType[] = ['HUMAN', 'AI', 'FLAG']

/** 只读流程图预览：按阶段分组静态渲染，按 sortOrder 排序 */
function FlowPreview({ nodes }: { nodes: EditableNode[] }) {
  const stages: string[] = []
  for (const node of nodes) {
    const stage = node.stage.trim() || '未命名阶段'
    if (!stages.includes(stage)) stages.push(stage)
  }

  // 按 sortOrder 排序节点
  const sortedNodes = [...nodes].sort((a, b) => {
    const orderA = a.sortOrder ?? Infinity
    const orderB = b.sortOrder ?? Infinity
    return orderA - orderB
  })

  return (
    <div className="rounded-lg border bg-muted/30 p-3" data-testid="flow-preview">
      <div className="mb-2 text-xs font-medium text-muted-foreground">流程预览（只读）</div>
      <div className="space-y-3">
        {stages.map((stage) => (
          <div key={stage}>
            <div className="mb-1 text-xs font-semibold text-foreground">{stage}</div>
            <div className="flex flex-wrap gap-1.5">
              {sortedNodes
                .filter((n) => (n.stage.trim() || '未命名阶段') === stage)
                .map((n) => (
                  <Badge key={n._uid} variant="secondary">
                    {NODE_TYPE_LABELS[n.type]} · {n.name || n.nodeKey || '未命名'}
                  </Badge>
                ))}
            </div>
          </div>
        ))}
      </div>
      {nodes.some((n) => n.dependsOn.length > 0) && (
        <div className="mt-3 space-y-0.5 border-t pt-2 text-xs text-muted-foreground">
          {nodes.flatMap((n) =>
            n.dependsOn.map((dep) => (
              <div key={`${n._uid}-${dep}`}>
                {dep || '?'} → {n.nodeKey || '?'}
              </div>
            )),
          )}
        </div>
      )}
    </div>
  )
}

/** 可排序的节点项组件 */
function SortableNodeItem({
  node,
  index,
  isCollapsed,
  readOnly,
  showAgentConfig,
  availableServerTypes,
  controllerId,
  capabilitiesLoading,
  nodes,
  onToggleCollapse,
  onRemove,
  onUpdate,
  onUpdateAgentConfig,
  onToggleDependsOn,
}: {
  node: EditableNode
  index: number
  isCollapsed: boolean
  readOnly: boolean
  showAgentConfig: boolean
  availableServerTypes: string[]
  controllerId: string
  capabilitiesLoading?: boolean
  nodes: EditableNode[]
  onToggleCollapse: (uid: string) => void
  onRemove: (uid: string) => void
  onUpdate: (uid: string, patch: Partial<EditableNode>) => void
  onUpdateAgentConfig: (uid: string, patch: Partial<AgentConfigForm>) => void
  onToggleDependsOn: (uid: string, depKey: string, checked: boolean) => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: node._uid })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : 0,
  }

  const displayName = node.name.trim() || node.nodeKey.trim() || `节点 ${index + 1}`
  const bodyId = `workflow-node-body-${node._uid}`
  const summary = showAgentConfig
    ? agentConfigSummary(node)
    : readOnly
      ? '模板不含 Agent 配置'
      : ''
  const indexLabel = `节点 ${index + 1}`

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="min-w-0 space-y-3 rounded-lg border p-3"
      data-testid={`workflow-node-${node._uid}`}
      data-node-index={index}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          {!readOnly && (
            <button
              type="button"
              className="cursor-grab active:cursor-grabbing"
              aria-label={`拖动排序 ${index + 1}`}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-4 text-muted-foreground" />
            </button>
          )}
          <Button
            size="xs"
            variant="ghost"
            aria-label={`${isCollapsed ? '展开' : '折叠'}节点 ${index + 1}`}
            aria-expanded={!isCollapsed}
            aria-controls={isCollapsed ? undefined : bodyId}
            onClick={() => onToggleCollapse(node._uid)}
          >
            {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </Button>
          {NODE_TYPE_ORDER.map((t) => (
            <Button
              key={t}
              size="xs"
              variant={node.type === t ? 'default' : 'outline'}
              aria-pressed={node.type === t}
              disabled={readOnly}
              onClick={() =>
                onUpdate(node._uid, {
                  type: t,
                  linkUpstreamPullRequest: t === 'HUMAN' ? node.linkUpstreamPullRequest : false,
                })
              }
            >
              {NODE_TYPE_LABELS[t]}
            </Button>
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{displayName}</span>
          {isCollapsed && node.type === 'AI' && summary && (
            <Badge variant="outline" className="max-w-full truncate font-normal">
              {summary}
            </Badge>
          )}
          {!readOnly && nodes.length > 1 && (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`删除节点 ${index + 1}`}
              onClick={() => onRemove(node._uid)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {!isCollapsed && (
        <div id={bodyId} className="min-w-0 space-y-3">
          {showAgentConfig && node.type === 'AI' && (
            <AgentConfigFields
              nodeName={displayName}
              config={node.agentConfig ?? emptyAgentConfig()}
              availableServerTypes={availableServerTypes}
              controllerId={controllerId}
              readOnly={readOnly}
              capabilitiesLoading={capabilitiesLoading}
              onChange={(patch) => onUpdateAgentConfig(node._uid, patch)}
            />
          )}

          {node.type === 'AI' && (
            <SessionBehaviorFields
              nodeType={node.type}
              nodeName={displayName}
              value={node}
              readOnly={readOnly}
              onChange={(patch) => onUpdate(node._uid, patch)}
            />
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="min-w-0 space-y-1.5">
              <Label>节点标识</Label>
              <Input
                aria-label={`${indexLabel} 标识`}
                value={node.nodeKey}
                onChange={(e) => onUpdate(node._uid, { nodeKey: e.target.value })}
                placeholder="如: requirement"
                disabled={readOnly}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label>节点名称</Label>
              <Input
                aria-label={`${indexLabel} 名称`}
                value={node.name}
                onChange={(e) => onUpdate(node._uid, { name: e.target.value })}
                placeholder="如: 产品需求"
                disabled={readOnly}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label>所属阶段</Label>
              <Input
                aria-label={`${indexLabel} 阶段`}
                value={node.stage}
                onChange={(e) => onUpdate(node._uid, { stage: e.target.value })}
                placeholder="如: 方案阶段"
                disabled={readOnly}
              />
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label>节点描述</Label>
            <Input
              aria-label={`${indexLabel} 描述`}
              value={node.description}
              onChange={(e) => onUpdate(node._uid, { description: e.target.value })}
              placeholder="可选"
              disabled={readOnly}
            />
          </div>

          {node.type === 'AI' && (
            <>
              <div className="min-w-0 space-y-1.5">
                <Label>提示词（每行一条）</Label>
                <textarea
                  aria-label={`${indexLabel} 提示词`}
                  className="min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                  value={node.promptsText}
                  onChange={(e) => onUpdate(node._uid, { promptsText: e.target.value })}
                  placeholder={'每行一条提示词\n如: 参照项目中的 AGENTS.md 产出技术方案'}
                  disabled={readOnly}
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label>产物标题（每行一条）</Label>
                <textarea
                  aria-label={`${indexLabel} 产物标题`}
                  className="min-h-12 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                  value={node.artifactTitlesText}
                  onChange={(e) => onUpdate(node._uid, { artifactTitlesText: e.target.value })}
                  placeholder={'每行一个产物标题\n如: 产品需求和技术方案'}
                  disabled={readOnly}
                />
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  aria-label={`${indexLabel} Worktree 隔离`}
                  checked={node.requiresWorktree}
                  onCheckedChange={(checked) =>
                    onUpdate(node._uid, { requiresWorktree: checked === true })
                  }
                  disabled={readOnly}
                />
                <Label>该节点会话需要 Worktree 隔离</Label>
              </div>
            </>
          )}

          {node.type === 'HUMAN' && (
            <div className="flex items-center gap-2">
              <Switch
                aria-label={`${indexLabel} 联动上游 Pull Request`}
                checked={node.linkUpstreamPullRequest}
                onCheckedChange={(checked) =>
                  onUpdate(node._uid, { linkUpstreamPullRequest: checked === true })
                }
                disabled={readOnly}
              />
              <Label>联动上游 Pull Request</Label>
            </div>
          )}

          {nodes.filter((other) => other._uid !== node._uid).some((n) => n.nodeKey.trim()) && (
            <div className="min-w-0 space-y-1.5">
              <Label>依赖的上游节点</Label>
              <div className="flex flex-wrap gap-3">
                {nodes.map((other) => {
                  const depKey = other.nodeKey.trim()
                  if (other._uid === node._uid || !depKey) return null
                  const checked = node.dependsOn.includes(depKey)
                  return (
                    <label
                      key={other._uid}
                      className="flex items-center gap-1.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={checked}
                        disabled={readOnly}
                        onChange={(e) => onToggleDependsOn(node._uid, depKey, e.target.checked)}
                      />
                      {other.name.trim() || depKey}（{depKey}）
                    </label>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface AgentConfigFieldsProps {
  nodeName: string
  config: AgentConfigForm
  availableServerTypes: string[]
  controllerId: string
  readOnly: boolean
  /** 能力查询进行中：只展示加载态，不输出「暂无可用工具」结论 */
  capabilitiesLoading?: boolean
  onChange: (patch: Partial<AgentConfigForm>) => void
}

/**
 * 单节点 Agent 配置区：标题行（含刷新按钮）+ Harness / Mode / Model 三列 + Worktree 开关。
 * 刷新按钮固定在标题行右侧，不再作为第 4 个网格子项掉行。
 */
export function AgentConfigFields({
  nodeName,
  config,
  availableServerTypes,
  controllerId,
  readOnly,
  capabilitiesLoading = false,
  onChange,
}: AgentConfigFieldsProps) {
  const { modes, models, probing, refreshing, refresh } = useAcpServerOptions(
    controllerId,
    config.acpServerType,
  )

  const handleRefresh = async () => {
    const ok = await refresh()
    if (ok) toast.success('选项已刷新')
    else toast.error('刷新失败，可重试')
  }

  return (
    <div className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">Agent 配置</div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={`${nodeName} 刷新选项`}
          disabled={readOnly || !config.acpServerType || refreshing}
          onClick={() => {
            void handleRefresh()
          }}
        >
          <RefreshCw className="size-3.5" />
          {refreshing ? '刷新中...' : '刷新选项'}
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <Label>Harness 工具</Label>
          <Select
            value={config.acpServerType}
            onValueChange={(v) =>
              // 切换 Harness 原子清空旧的 Mode / Model，避免跨 Harness 残留
              v && onChange({ acpServerType: v, modeId: '', modelId: '' })
            }
          >
            <SelectTrigger aria-label={`${nodeName} Harness 工具`} disabled={readOnly}>
              <SelectValue>{config.acpServerType || '选择工具'}</SelectValue>
              <SelectIcon />
            </SelectTrigger>
            <SelectPopup>
              {availableServerTypes.length > 0 ? (
                availableServerTypes.map((t) => (
                  <SelectItem key={t} value={t}>
                    <SelectItemText>{t}</SelectItemText>
                  </SelectItem>
                ))
              ) : config.acpServerType ? (
                <SelectItem value={config.acpServerType}>
                  <SelectItemText>{config.acpServerType}</SelectItemText>
                </SelectItem>
              ) : null}
            </SelectPopup>
          </Select>
          {controllerId && !capabilitiesLoading && availableServerTypes.length === 0 && (
            <p className="text-xs text-muted-foreground">该 Controller 暂无可用工具</p>
          )}
          {controllerId && capabilitiesLoading && (
            <p className="text-xs text-muted-foreground">正在加载可用工具…</p>
          )}
        </div>
        <AgentOptionField
          label="Mode（可选）"
          ariaLabel={`${nodeName} Mode`}
          value={config.modeId}
          options={modes}
          probing={probing}
          disabled={readOnly}
          onChange={(v) => onChange({ modeId: v })}
        />
        <AgentOptionField
          label="模型（可选）"
          ariaLabel={`${nodeName} 模型`}
          value={config.modelId}
          options={models}
          probing={probing}
          disabled={readOnly}
          onChange={(v) => onChange({ modelId: v })}
        />
      </div>
      <div className="flex items-center gap-2">
        <Switch
          aria-label={`${nodeName} 初始化新 Worktree`}
          checked={config.initNewWorktree}
          onCheckedChange={(checked) => onChange({ initNewWorktree: checked === true })}
          disabled={readOnly}
        />
        <Label>初始化新 Worktree</Label>
      </div>
    </div>
  )
}

export interface SessionBehaviorFieldsProps {
  /** 节点类型：仅 AI 节点渲染本区（HUMAN/FLAG 无会话概念） */
  nodeType: WorkflowNodeType
  /** 用于 aria-label 区分节点 */
  nodeName: string
  value: SessionBehaviorForm
  readOnly: boolean
  onChange: (patch: Partial<SessionBehaviorForm>) => void
}

const SESSION_BEHAVIOR_OPTIONS: { value: WorkflowNodeSessionBehavior; label: string }[] = [
  { value: 'NEW_SESSION', label: '新会话' },
  { value: 'ORIGINAL_SESSION', label: '原始会话' },
]

/**
 * 节点会话行为配置区（模板/已配置/实例化三入口与实例节点编辑弹窗共用）：
 * 「返工时」「打回后」两组单选；选「原始会话」才展示对应「压缩原始上下文」勾选，
 * 切到「新会话」时隐藏并重置为 false。
 */
export function SessionBehaviorFields({
  nodeType,
  nodeName,
  value,
  readOnly,
  onChange,
}: SessionBehaviorFieldsProps) {
  const groupId = useId()
  if (nodeType !== 'AI') return null

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-3" data-testid="session-behavior-fields">
      <div className="text-sm font-medium">会话行为</div>

      <div className="space-y-2" role="radiogroup" aria-label={`${nodeName} 返工时会话行为`}>
        <Label>返工时（节点被打回后再次执行）</Label>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {SESSION_BEHAVIOR_OPTIONS.map((option) => (
            <label key={option.value} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name={`rework-session-behavior-${groupId}`}
                value={option.value}
                aria-label={`${nodeName} 返工时 ${option.label}`}
                checked={value.reworkSessionBehavior === option.value}
                disabled={readOnly}
                onChange={() =>
                  onChange({
                    reworkSessionBehavior: option.value,
                    ...(option.value === 'NEW_SESSION'
                      ? { reworkCompactOriginalContext: false }
                      : {}),
                  })
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        {value.reworkSessionBehavior === 'ORIGINAL_SESSION' && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              aria-label={`${nodeName} 返工时压缩原始上下文`}
              checked={value.reworkCompactOriginalContext}
              disabled={readOnly}
              onChange={(e) => onChange({ reworkCompactOriginalContext: e.target.checked })}
            />
            <span>压缩原始上下文</span>
          </label>
        )}
      </div>

      <div className="space-y-2" role="radiogroup" aria-label={`${nodeName} 打回后会话行为`}>
        <Label>打回后（打回上游完成后再次流转到本节点）</Label>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {SESSION_BEHAVIOR_OPTIONS.map((option) => (
            <label key={option.value} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name={`resume-session-behavior-${groupId}`}
                value={option.value}
                aria-label={`${nodeName} 打回后 ${option.label}`}
                checked={value.resumeSessionBehavior === option.value}
                disabled={readOnly}
                onChange={() =>
                  onChange({
                    resumeSessionBehavior: option.value,
                    ...(option.value === 'NEW_SESSION'
                      ? { resumeCompactOriginalContext: false }
                      : {}),
                  })
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        {value.resumeSessionBehavior === 'ORIGINAL_SESSION' && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              aria-label={`${nodeName} 打回后压缩原始上下文`}
              checked={value.resumeCompactOriginalContext}
              disabled={readOnly}
              onChange={(e) => onChange({ resumeCompactOriginalContext: e.target.checked })}
            />
            <span>压缩原始上下文</span>
          </label>
        )}
      </div>
    </div>
  )
}

interface WorkflowGraphEditorProps {
  nodes: EditableNode[]
  onNodesChange: (nodes: EditableNode[]) => void
  /** 只读查看 */
  readOnly?: boolean
  /** 是否展示 Agent 配置编辑（模板编辑器为 false；已配置/实例化界面为 true） */
  showAgentConfig?: boolean
  /** 可选 acpServerType 列表（已配置/实例化界面由父组件按 controller capabilities 传入） */
  availableServerTypes?: string[]
  /** 用于探测 Mode/模型可选选项的 controllerId */
  controllerId?: string
  /** 控制器能力查询是否加载中（透传批量工具条，避免误判无 Harness） */
  capabilitiesLoading?: boolean
  /** 外部重置折叠状态的键（如模板 id / 文件名） */
  resetKey?: string
  /** 校验定位：需要展开并滚动到视图中的节点下标（配合 revealNonce 重复触发） */
  revealIndex?: number | null
  /** 定位信号（每次校验失败递增；相同节点下标也能再次触发滚动） */
  revealNonce?: number
}

/**
 * 节点图表单组件：增删节点、依赖多选、提示词/产物、阶段、Agent 配置。
 * 以客户端 `_uid` 作为 React key / dnd id / 折叠键，保证拖拽、删除与标识编辑不串位；
 * 默认全部折叠，新增节点默认展开，只读仍可展开查看。
 */
export default function WorkflowGraphEditor({
  nodes,
  onNodesChange,
  readOnly = false,
  showAgentConfig = false,
  availableServerTypes = [],
  controllerId = '',
  capabilitiesLoading = false,
  resetKey = 'default',
  revealIndex = null,
  revealNonce = 0,
}: WorkflowGraphEditorProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => new Set(nodes.map((node) => node._uid)),
  )
  const skipCollapseUidRef = useRef<string | null>(null)
  const knownUidsRef = useRef<Set<string>>(new Set(nodes.map((node) => node._uid)))
  const prevResetKeyRef = useRef(resetKey)
  const containerRef = useRef<HTMLDivElement>(null)

  // 外部替换节点图（模板切换等）时按 resetKey 重置为全部折叠
  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    setCollapsed(new Set(nodes.map((node) => node._uid)))
  }, [resetKey, nodes])

  // 与节点列表保持同步：已有节点保留折叠态；新出现的外部节点默认折叠；
  // 通过「添加节点」显式加入的节点默认展开（skipCollapseUidRef）。
  useEffect(() => {
    const known = knownUidsRef.current
    const skipUid = skipCollapseUidRef.current
    const currentUids = new Set(nodes.map((node) => node._uid))
    setCollapsed((prev) => {
      const next = new Set<string>()
      for (const node of nodes) {
        if (known.has(node._uid)) {
          if (prev.has(node._uid)) next.add(node._uid)
        } else if (skipUid !== node._uid) {
          next.add(node._uid)
        }
      }
      return next
    })
    knownUidsRef.current = currentUids
    skipCollapseUidRef.current = null
  }, [nodes])
  // 校验定位：展开目标节点并滚动到视图（revealNonce 支持同一下标重复触发）
  useEffect(() => {
    if (revealIndex == null || nodes[revealIndex] == null) return
    const targetUid = nodes[revealIndex]._uid
    setCollapsed((prev) => {
      if (!prev.has(targetUid)) return prev
      const next = new Set(prev)
      next.delete(targetUid)
      return next
    })
    const frame = requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(
        `[data-node-index="${revealIndex}"]`,
      )
      target?.scrollIntoView?.({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
    // revealNonce 用于同一下标重复定位；nodes 仅用于校验下标存在
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealIndex, revealNonce])

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  const updateNode = (uid: string, patch: Partial<EditableNode>) => {
    onNodesChange(nodes.map((n) => (n._uid === uid ? { ...n, ...patch } : n)))
  }

  const updateAgentConfig = (uid: string, patch: Partial<AgentConfigForm>) => {
    onNodesChange(
      nodes.map((n) =>
        n._uid === uid
          ? { ...n, agentConfig: { ...(n.agentConfig ?? emptyAgentConfig()), ...patch } }
          : n,
      ),
    )
  }

  const removeNode = (uid: string) => {
    const removed = nodes.find((n) => n._uid === uid)
    if (!removed) return
    onNodesChange(
      nodes
        .filter((n) => n._uid !== uid)
        .map((n) => ({
          ...n,
          dependsOn: n.dependsOn.filter((dep) => dep !== removed.nodeKey.trim()),
        })),
    )
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.delete(uid)
      return next
    })
  }

  const toggleDependsOn = (uid: string, depKey: string, checked: boolean) => {
    onNodesChange(
      nodes.map((n) => {
        if (n._uid !== uid) return n
        return {
          ...n,
          dependsOn: checked
            ? [...n.dependsOn, depKey]
            : n.dependsOn.filter((d) => d !== depKey),
        }
      }),
    )
  }

  const addNode = () => {
    const node = createEmptyNode('AI')
    // 新节点默认展开：同步 effect 遇到该 uid 不加入折叠集合
    skipCollapseUidRef.current = node._uid
    onNodesChange([...nodes, node])
  }

  const toggleCollapse = (uid: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(uid)) next.delete(uid)
      else next.add(uid)
      return next
    })
  }

  const expandAll = () => setCollapsed(new Set())
  const collapseAll = () => setCollapsed(new Set(nodes.map((node) => node._uid)))

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const oldIndex = nodes.findIndex((n) => n._uid === active.id)
    const newIndex = nodes.findIndex((n) => n._uid === over.id)

    if (oldIndex !== -1 && newIndex !== -1) {
      const newNodes = arrayMove(nodes, oldIndex, newIndex)
      // 拖拽结束时重排并写入 sortOrder（0..n-1）
      const sortedNodes = newNodes.map((node, index) => ({
        ...node,
        sortOrder: index,
      }))
      onNodesChange(sortedNodes)
    }
  }

  const handleBatchApply = (
    selection: AgentConfigSelection,
    options: { onlyUnconfigured: boolean },
  ): number => {
    const result = applyAgentConfigBatch(nodes, selection, options)
    if (result.affectedCount > 0) onNodesChange(result.nodes)
    return result.affectedCount
  }

  return (
    <div className="min-w-0 space-y-3" ref={containerRef}>
      {showAgentConfig && !readOnly && (
        <BatchAgentConfigToolbar
          controllerId={controllerId}
          availableServerTypes={availableServerTypes}
          capabilitiesLoading={capabilitiesLoading}
          targetCount={nodes.filter((node) => node.type === 'AI').length}
          onApply={handleBatchApply}
        />
      )}

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={addNode}>
            <Plus className="size-3.5" />
            添加节点
          </Button>
          {nodes.length > 0 && (
            <>
              <Button variant="ghost" size="sm" onClick={expandAll}>
                全部展开
              </Button>
              <Button variant="ghost" size="sm" onClick={collapseAll}>
                全部折叠
              </Button>
            </>
          )}
        </div>
      )}

      {readOnly && nodes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={expandAll}>
            全部展开
          </Button>
          <Button variant="ghost" size="sm" onClick={collapseAll}>
            全部折叠
          </Button>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext
          items={nodes.map((node) => node._uid)}
          strategy={verticalListSortingStrategy}
        >
          {nodes.map((node, index) => (
            <SortableNodeItem
              key={node._uid}
              node={node}
              index={index}
              isCollapsed={collapsed.has(node._uid)}
              readOnly={readOnly}
              showAgentConfig={showAgentConfig}
              availableServerTypes={availableServerTypes}
              controllerId={controllerId}
              nodes={nodes}
              onToggleCollapse={toggleCollapse}
              onRemove={removeNode}
              onUpdate={updateNode}
              onUpdateAgentConfig={updateAgentConfig}
              onToggleDependsOn={toggleDependsOn}
            />
          ))}
        </SortableContext>
      </DndContext>

      <FlowPreview nodes={nodes} />
    </div>
  )
}
