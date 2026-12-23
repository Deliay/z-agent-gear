import dagre from '@dagrejs/dagre'
import type { Node } from '@xyflow/react'
import type {
  WorkflowInstanceData,
  WorkflowNodeData,
  WorkflowNodeStatus,
  WorkflowNodeType,
  WorkflowPullRequestLinkData,
} from '@/graphql/workflow'
import { harnessLabel } from '@/lib/harness-labels'
import { ARTIFACT_KEY_MARKER, artifactTitle, findArtifactOwner } from '@/lib/artifact-owners'
import { buildGraphEdges } from './graph-edges'

/** 竖向卡片统一宽度（dagre 测量与视觉宽度必须一致，否则排班失效） */
export const GRAPH_NODE_WIDTH = 320
/** 并行分支横向间距 / 层级纵向间距 / 多入边分道间距 */
export const GRAPH_NODE_SEP = 56
export const GRAPH_RANK_SEP = 88
export const GRAPH_EDGE_SEP = 24
/** 单个节点最多可见资源小卡片数量，其余折叠为「+N」 */
export const MAX_NODE_RESOURCES = 2
/** 卡片内次多可见 PR 条目数，其余折叠为「+N」 */
export const MAX_NODE_PULL_REQUESTS = 2

export { ARTIFACT_KEY_MARKER }

export type GraphResourceKind = 'blackboard' | 'prompt' | 'pr'

export interface GraphResource {
  id: string
  kind: GraphResourceKind
  title: string
  /** 黑板产物 / 追加提示词的文本内容 */
  value: string | null
  /** PR 链接 */
  url: string | null
  /** 检查项链接（仅 PR 资源） */
  checkRunUrl: string | null
  pullRequestId: string | null
  /** 归属节点 id；null = 实例级资源行 */
  nodeId: string | null
}

export interface NodeCardViewModel {
  instanceId: string
  nodeId: string
  name: string
  type: WorkflowNodeType
  status: WorkflowNodeStatus
  stage: string
  description: string | null
  /** Harness 展示名（未知回退原值） */
  harness: string | null
  /** 模型展示名（按节点自身 Harness 解析，失败回退 modelId 原值） */
  model: string | null
  sessionId: string | null
  startedAt?: string | null
  /** 实例详情提供的节点主会话最新 Token 用量摘要；null = 无摘要 */
  tokenUsage: number | null
  /** 进入 QUEUED 的 ISO 时间（仅排队态有值） */
  queuedAt: string | null
  /** 排队排位（1-based，仅 QUEUED 且有有效队列项有值） */
  queuePosition: number | null
  reworkCount: number
  /** PR 唯一数据源（资源集合中不再包含 PR） */
  prLinks: WorkflowPullRequestLinkData[]
  hasCheckRun: boolean
  /** 仅黑板产物与追加提示词（已剥离 PR） */
  resources: GraphResource[]
  /** 超出 MAX_NODE_RESOURCES 被折叠的资源数量（不含 PR） */
  moreResources: number
  /** 人类节点待裁决（READY / RUNNING / REWORK） */
  approvalPending: boolean
  /** 会话存在待处理交互（提问/审批）：卡片渲染待处理入口 */
  hasPendingInteraction: boolean
}

export interface WorkflowGraphNodeData extends NodeCardViewModel {
  /** React Flow 要求节点 data 满足可索引约束 */
  [key: string]: unknown
  /** 当前节点是否正在详情抽屉中被检视 */
  selected?: boolean
  /** 实例不可用（控制器离线/已删除）：禁用流转类入口 */
  unavailable?: boolean
  onOpenDetail: (nodeId: string) => void
  onOpenResource: (resource: GraphResource) => void
  onOpenSession?: (sessionId: string) => void
  /** 卡片「去审批」单入口：打开抽屉并聚焦审批区 */
  onOpenApproval: (nodeId: string) => void
}

/** React Flow 自定义节点类型（节点 data 为卡片视图模型） */
export type WorkflowGraphNode = Node<WorkflowGraphNodeData, 'workflowNode'>

export interface ResourceOwnership {
  byNode: Map<string, GraphResource[]>
  instanceResources: GraphResource[]
}

export interface GraphViewModel {
  nodes: WorkflowGraphNode[]
  edges: ReturnType<typeof buildGraphEdges>
  instanceResources: GraphResource[]
}

const ACTIVE_STATUSES: WorkflowNodeStatus[] = ['RUNNING', 'REWORK']

/**
 * 资源归属纯函数：
 * - 黑板条目按 key 前缀 `{nodeId}-{nodeName}-产物-` 归属（与 `WorkflowNodeTree.artifactsOf` 同构）
 * - Pull Request 按 `pullRequestLinks[].nodeId` 精确归属；**已归属 PR 不进入 `byNode`**（单源：只在 `prLinks` 渲染）
 * - 追加提示词：恰好一个 RUNNING/REWORK 节点时归属该节点，否则（多执行中/零执行中）入实例资源行
 * - 无法解析归属的一律入实例资源行（可见可点，不丢失）；`blackboardTrash` 永不渲染
 */
export function buildResourceOwnership(instance: WorkflowInstanceData): ResourceOwnership {
  const byNode = new Map<string, GraphResource[]>()
  for (const node of instance.nodes) byNode.set(node.id, [])
  const instanceResources: GraphResource[] = []
  const activeNodes = instance.nodes.filter((node) => ACTIVE_STATUSES.includes(node.status))

  for (const entry of instance.blackboard) {
    const owner = findArtifactOwner(instance.nodes, entry.key)
    const title = owner ? artifactTitle(owner, entry.key) : entry.key
    const resource: GraphResource = {
      id: `blackboard:${entry.key}`,
      kind: 'blackboard',
      title,
      value: entry.value,
      url: null,
      checkRunUrl: null,
      pullRequestId: null,
      nodeId: owner?.id ?? null,
    }
    if (owner) {
      byNode.get(owner.id)!.push(resource)
    } else {
      instanceResources.push(resource)
    }
  }

  for (const link of instance.pullRequestLinks) {
    const ownerId = byNode.has(link.nodeId) ? link.nodeId : null
    // 已归属 PR 不进入节点资源集合：卡片由 prLinks 单源渲染，避免重复与「+N 里还是 PR」
    if (ownerId) continue
    instanceResources.push({
      id: `pr:${link.nodeId}:${link.pullRequestId}`,
      kind: 'pr',
      title: link.pullRequestId,
      value: null,
      url: link.prUrl,
      checkRunUrl: link.checkRunUrl,
      pullRequestId: link.pullRequestId,
      nodeId: null,
    })
  }

  const promptOwnerId = activeNodes.length === 1 ? activeNodes[0].id : null
  for (const prompt of instance.additionalPrompts) {
    const resource: GraphResource = {
      id: `prompt:${prompt.key}`,
      kind: 'prompt',
      title: prompt.key,
      value: prompt.value,
      url: null,
      checkRunUrl: null,
      pullRequestId: null,
      nodeId: promptOwnerId,
    }
    if (promptOwnerId) {
      byNode.get(promptOwnerId)!.push(resource)
    } else {
      instanceResources.push(resource)
    }
  }

  return { byNode, instanceResources }
}

export interface BuildNodeViewModelOptions {
  /** Harness 类型 → (modelId → 展示名) 映射；多 Harness 各自解析，缺失回退 modelId */
  modelLabelsByHarness?: Record<string, Record<string, string>>
}

export function toNodeCardViewModel(
  instance: WorkflowInstanceData,
  node: WorkflowNodeData,
  resources: GraphResource[],
  options: BuildNodeViewModelOptions = {},
): NodeCardViewModel {
  const prLinks = instance.pullRequestLinks.filter((link) => link.nodeId === node.id)
  const harnessType = node.agentConfig?.acpServerType ?? null
  const modelId = node.agentConfig?.modelId ?? null
  const labelMap = harnessType ? options.modelLabelsByHarness?.[harnessType] : undefined
  return {
    instanceId: instance.id,
    nodeId: node.id,
    name: node.name,
    type: node.type,
    status: node.status,
    stage: node.stage,
    description: node.description,
    harness: harnessType ? harnessLabel(harnessType) : null,
    model: modelId ? (labelMap?.[modelId] ?? modelId) : null,
    sessionId: node.sessionId,
    startedAt: node.startedAt,
    tokenUsage: node.tokenUsage ?? null,
    queuedAt: node.queuedAt ?? null,
    queuePosition: node.queuePosition ?? null,
    reworkCount: node.reworkCount,
    prLinks,
    hasCheckRun: prLinks.some((link) => Boolean(link.checkRunUrl)),
    resources: resources.slice(0, MAX_NODE_RESOURCES),
    moreResources: Math.max(0, resources.length - MAX_NODE_RESOURCES),
    approvalPending:
      node.type === 'HUMAN' &&
      (node.status === 'READY' || node.status === 'RUNNING' || node.status === 'REWORK'),
    hasPendingInteraction: Boolean(
      node.sessionId && (instance.pendingInteractionSessionIds ?? []).includes(node.sessionId),
    ),
  }
}

/**
 * 卡片结构高度估算（仅首帧使用，`node.measured` 为第二级权威来源）：
 * 由分段常量推导（内边距 + 顶栏 + 元信息行 + 条件段），区间 88–320px，不再使用单一硬上限。
 */
export const ESTIMATE_MIN_HEIGHT = 88
export const ESTIMATE_MAX_HEIGHT = 320

const HEIGHT_SEGMENTS = {
  base: 88,
  metaRow: 20,
  queueRow: 18,
  liveActivity: 18,
  pendingInteraction: 22,
  approvalEntry: 32,
  prSection: 26,
  prRow: 22,
  resourceSection: 26,
  resourceRow: 22,
} as const

export type NodeHeightInput = Pick<
  NodeCardViewModel,
  | 'type'
  | 'status'
  | 'sessionId'
  | 'approvalPending'
  | 'hasPendingInteraction'
  | 'prLinks'
  | 'resources'
  | 'moreResources'
>

export function estimateNodeHeight(viewModel: NodeHeightInput): number {
  let height = HEIGHT_SEGMENTS.base
  if (viewModel.type === 'AI') height += HEIGHT_SEGMENTS.metaRow
  if (viewModel.status === 'QUEUED') height += HEIGHT_SEGMENTS.queueRow
  if (viewModel.type === 'AI' && ACTIVE_STATUSES.includes(viewModel.status)) {
    height += HEIGHT_SEGMENTS.liveActivity
  }
  if (viewModel.hasPendingInteraction) height += HEIGHT_SEGMENTS.pendingInteraction
  if (viewModel.approvalPending) height += HEIGHT_SEGMENTS.approvalEntry

  const visiblePrs = Math.min(MAX_NODE_PULL_REQUESTS, viewModel.prLinks.length)
  if (visiblePrs > 0) {
    height += HEIGHT_SEGMENTS.prSection + HEIGHT_SEGMENTS.prRow * visiblePrs
  }

  const chipCount = viewModel.resources.length + (viewModel.moreResources > 0 ? 1 : 0)
  if (chipCount > 0) {
    const rows = Math.min(2, Math.max(1, Math.ceil(chipCount / 2)))
    height += HEIGHT_SEGMENTS.resourceSection + HEIGHT_SEGMENTS.resourceRow * rows
  }

  return Math.min(ESTIMATE_MAX_HEIGHT, Math.max(ESTIMATE_MIN_HEIGHT, height))
}

export interface LayoutInput {
  id: string
  dependsOn: string[]
  height: number
}

const SIGNATURE_QUANTIZATION = 2

/** 量化高度（2px）避免亚像素测量抖动触发重排 */
export function quantizeHeight(height: number): number {
  const safe = Number.isFinite(height) ? Math.max(0, height) : 0
  return Math.round(safe / SIGNATURE_QUANTIZATION) * SIGNATURE_QUANTIZATION
}

/**
 * 布局签名 = 节点集合 + 各节点量化高度（2px）。签名不变则不重排，
 * 从而在 5s 轮询下保持坐标稳定、不打断用户手势。
 */
export function layoutSignature(inputs: Array<{ id: string; height: number }>): string {
  return inputs
    .map((input) => `${input.id}#${quantizeHeight(input.height)}`)
    .sort()
    .join('|')
}

export function shouldRelayout(
  previous: string | null | undefined,
  next: string,
): boolean {
  return previous !== next
}

/** 降级布局：估算高度顺序堆叠，保证 dagre 异常时画布仍可渲染可点击 */
function fallbackLayout(inputs: LayoutInput[]): Map<string, { x: number; y: number; height: number }> {
  const positions = new Map<string, { x: number; y: number; height: number }>()
  let y = 0
  for (const input of inputs) {
    const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 140
    positions.set(input.id, { x: 0, y, height })
    y += height + GRAPH_RANK_SEP
  }
  return positions
}

/**
 * dagre 竖向布局（rankdir TB）：返回每个节点的左上角坐标。
 * 自环与未知依赖忽略；布局抛错时降级为顺序堆叠（不白屏）。
 */
export function layoutGraphNodes(
  inputs: LayoutInput[],
): Map<string, { x: number; y: number; height: number }> {
  try {
    const graph = new dagre.graphlib.Graph()
    graph.setDefaultEdgeLabel(() => ({}))
    graph.setGraph({
      rankdir: 'TB',
      nodesep: GRAPH_NODE_SEP,
      ranksep: GRAPH_RANK_SEP,
      edgesep: GRAPH_EDGE_SEP,
    })

    const known = new Set(inputs.map((input) => input.id))
    for (const input of inputs) {
      const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 140
      graph.setNode(input.id, { width: GRAPH_NODE_WIDTH, height })
    }
    for (const input of inputs) {
      for (const dependency of input.dependsOn) {
        if (dependency !== input.id && known.has(dependency)) graph.setEdge(dependency, input.id)
      }
    }

    dagre.layout(graph)

    const positions = new Map<string, { x: number; y: number; height: number }>()
    for (const input of inputs) {
      const position = graph.node(input.id)
      if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
        return fallbackLayout(inputs)
      }
      const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 140
      positions.set(input.id, {
        x: position.x - GRAPH_NODE_WIDTH / 2,
        y: position.y - height / 2,
        height,
      })
    }
    return positions
  } catch {
    return fallbackLayout(inputs)
  }
}

/**
 * 自动定位窗口：按布局纵序（y 升序，同 y 按 x）排序后，定位第一个执行中节点，
 * 返回「前 before 个 + 自身 + 后 after 个」的 id 列表（索引越界自动收敛）。
 * 无执行中节点（或均不在布局中）返回空数组，调用方保持整图 fitView。
 */
export function pickFocusWindow(
  nodes: Array<{ id: string; position: { x: number; y: number } }>,
  activeIds: string[],
  before = 2,
  after = 2,
): string[] {
  if (activeIds.length === 0) return []
  const active = new Set(activeIds)
  const ordered = [...nodes].sort(
    (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
  )
  const index = ordered.findIndex((node) => active.has(node.id))
  if (index < 0) return []
  const start = Math.max(0, index - before)
  const end = Math.min(ordered.length - 1, index + after)
  return ordered.slice(start, end + 1).map((node) => node.id)
}

const NOOP_OPEN_DETAIL = (_nodeId: string) => {}
const NOOP_OPEN_RESOURCE = (_resource: GraphResource) => {}
const NOOP_OPEN_APPROVAL = (_nodeId: string) => {}

function toGraphNodeData(viewModel: NodeCardViewModel): WorkflowGraphNodeData {
  return {
    ...viewModel,
    onOpenDetail: NOOP_OPEN_DETAIL,
    onOpenResource: NOOP_OPEN_RESOURCE,
    onOpenApproval: NOOP_OPEN_APPROVAL,
  }
}

const SCALAR_DATA_KEYS = [
  'instanceId',
  'nodeId',
  'name',
  'type',
  'status',
  'stage',
  'description',
  'harness',
  'model',
  'sessionId',
  'startedAt',
  'tokenUsage',
  'queuedAt',
  'queuePosition',
  'reworkCount',
  'hasCheckRun',
  'moreResources',
  'approvalPending',
  'hasPendingInteraction',
  'selected',
  'unavailable',
] as const

function sameResource(a: GraphResource, b: GraphResource): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.value === b.value &&
    a.url === b.url &&
    a.checkRunUrl === b.checkRunUrl &&
    a.pullRequestId === b.pullRequestId &&
    a.nodeId === b.nodeId
  )
}

function samePullRequest(a: WorkflowPullRequestLinkData, b: WorkflowPullRequestLinkData): boolean {
  return (
    a.pullRequestId === b.pullRequestId &&
    a.prUrl === b.prUrl &&
    a.nodeId === b.nodeId &&
    a.nodeName === b.nodeName &&
    a.registeredAt === b.registeredAt &&
    a.checkRunUrl === b.checkRunUrl &&
    a.lastSyncedCommitSha === b.lastSyncedCommitSha &&
    a.lastSyncAt === b.lastSyncAt &&
    a.lastSyncError === b.lastSyncError
  )
}

/** 卡片派生字段是否等价（忽略回调引用，保证轮询时 data 引用稳定） */
export function isSameNodeCardData(a: object | undefined, b: object | undefined): boolean {
  if (!a || !b) return a === b
  const left = a as Partial<Record<string, unknown>>
  const right = b as Partial<Record<string, unknown>>
  for (const key of SCALAR_DATA_KEYS) {
    if (left[key] !== right[key]) return false
  }
  const aPrs = (left.prLinks ?? []) as WorkflowPullRequestLinkData[]
  const bPrs = (right.prLinks ?? []) as WorkflowPullRequestLinkData[]
  if (aPrs.length !== bPrs.length || !aPrs.every((link, index) => samePullRequest(link, bPrs[index]))) {
    return false
  }
  const aResources = (left.resources ?? []) as GraphResource[]
  const bResources = (right.resources ?? []) as GraphResource[]
  if (
    aResources.length !== bResources.length ||
    !aResources.every((resource, index) => sameResource(resource, bResources[index]))
  ) {
    return false
  }
  return true
}

/**
 * 轮询合并：坐标与派生字段均未变化的节点复用既有对象（保留 `measured` 与 data 引用），
 * 只替换真正变化的节点，避免 5s 轮询导致整图重渲染。
 */
export function mergeGraphNodes(
  previous: WorkflowGraphNode[],
  next: WorkflowGraphNode[],
): WorkflowGraphNode[] {
  const previousById = new Map(previous.map((node) => [node.id, node]))
  return next.map((node) => {
    const prev = previousById.get(node.id)
    if (!prev) return node
    const samePosition = prev.position.x === node.position.x && prev.position.y === node.position.y
    if (samePosition && isSameNodeCardData(prev.data, node.data)) return prev
    return { ...node, measured: prev.measured ?? node.measured }
  })
}

export interface BuildGraphViewModelOptions {
  modelLabelsByHarness?: Record<string, Record<string, string>>
  /** React Flow 实测高度：作为二次布局的唯一权威来源 */
  measuredHeights?: Map<string, number>
  /** 上一轮节点：签名相同则复用 data 引用，抑制轮询重建 */
  previousNodes?: WorkflowGraphNode[]
}

function resolveNodeHeight(measured: number | undefined, viewModel: NodeCardViewModel): number {
  if (measured != null && Number.isFinite(measured) && measured > 0) return measured
  return estimateNodeHeight(viewModel)
}

/**
 * 构建图表视图模型：节点卡片视图模型 + dagre TB 坐标 + 语义箭头连线 + 实例级资源行。
 */
export function buildGraphViewModel(
  instance: WorkflowInstanceData,
  options: BuildGraphViewModelOptions = {},
): GraphViewModel {
  const ownership = buildResourceOwnership(instance)
  const viewModels = instance.nodes.map((node) =>
    toNodeCardViewModel(instance, node, ownership.byNode.get(node.id) ?? [], options),
  )
  const heights = new Map(
    viewModels.map((viewModel) => [
      viewModel.nodeId,
      resolveNodeHeight(options.measuredHeights?.get(viewModel.nodeId), viewModel),
    ]),
  )
  const positions = layoutGraphNodes(
    instance.nodes.map((node) => ({
      id: node.id,
      dependsOn: node.dependsOn,
      height: heights.get(node.id) ?? 140,
    })),
  )
  const previousById = new Map((options.previousNodes ?? []).map((node) => [node.id, node]))

  const nodes: WorkflowGraphNode[] = instance.nodes.map((node) => {
    const viewModel = viewModels.find((candidate) => candidate.nodeId === node.id)!
    const position = positions.get(node.id)!
    const previous = previousById.get(node.id)
    // 派生字段等价时复用上一轮 data 引用（回调由画布层注入，此处不比较）
    const data =
      previous && isSameNodeCardData(previous.data, viewModel)
        ? previous.data
        : toGraphNodeData(viewModel)
    const samePosition =
      previous != null && previous.position.x === position.x && previous.position.y === position.y
    if (previous && samePosition && data === previous.data) return previous
    return {
      id: node.id,
      type: 'workflowNode',
      position: { x: position.x, y: position.y },
      data,
      width: GRAPH_NODE_WIDTH,
      style: { width: GRAPH_NODE_WIDTH },
      measured: previous?.measured,
    }
  })

  return {
    nodes,
    edges: buildGraphEdges(instance),
    instanceResources: ownership.instanceResources,
  }
}
