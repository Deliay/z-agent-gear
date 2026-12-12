import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  useNodesState,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Crosshair, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { logger } from '@/lib/logger'
import { nodeStatusColorVar } from './WorkflowNodeTreeConstants'
import { useGraphModelLabels } from '@/hooks/useGraphModelLabels'
import type { WorkflowInstanceData } from '@/graphql/workflow'
import WorkflowNodeCard from './graph/WorkflowNodeCard'
import StageBands from './graph/StageBands'
import { computeStageBands } from './graph/graph-stages'
import { ResourceChips } from './graph/ResourceChip'
import {
  GRAPH_NODE_WIDTH,
  buildGraphViewModel,
  layoutSignature,
  mergeGraphNodes,
  pickFocusWindow,
  shouldRelayout,
  type GraphResource,
  type WorkflowGraphNode,
} from './graph/graph-layout'
import type { NodeDetailTarget } from './NodeDetailDrawer'

interface WorkflowGraphViewProps {
  instance: WorkflowInstanceData
  /** 实例不可用（控制器离线/已删除）：禁用流转类操作 */
  unavailable?: boolean
  /** 当前正在详情抽屉中检视的节点 id（用于卡片高亮态） */
  selectedNodeId?: string | null
  /** 打开节点/资源详情抽屉 */
  onOpenDetail?: (target: NodeDetailTarget) => void
  /** 详情抽屉内「打开会话」 */
  onOpenSession?: (sessionId: string) => void
}

const NODE_TYPES = { workflowNode: WorkflowNodeCard }
const DEFAULT_CHROME_HEIGHT = 140

/**
 * 工作流图形视图：
 * - 画布 chrome 回到正常文档流（实例资源栏 + 工具条），不再覆盖首节点；
 * - 两阶段布局：结构估算首帧 → `measured` 真实高度二次校正，2px 量化签名抑制轮询抖动；
 * - 节点不可拖动；`fitView maxZoom=1`；连线按目标状态语义着色；阶段带叠加于节点之下。
 */
export default function WorkflowGraphView({
  instance,
  unavailable = false,
  selectedNodeId = null,
  onOpenDetail,
  onOpenSession,
}: WorkflowGraphViewProps) {
  const acpServerTypes = useMemo(
    () => instance.nodes.map((node) => node.agentConfig?.acpServerType ?? null),
    [instance.nodes],
  )
  const modelLabelsByHarness = useGraphModelLabels(instance.controllerId, acpServerTypes)

  // ---- 两阶段布局：实测高度（第二次布局的唯一权威来源）----
  const [measuredHeights, setMeasuredHeights] = useState<Map<string, number>>(() => new Map())
  const measuredRef = useRef<Map<string, number>>(measuredHeights)
  const signatureRef = useRef<string | null>(null)

  const viewModel = useMemo(
    () =>
      buildGraphViewModel(instance, {
        modelLabelsByHarness,
        measuredHeights: measuredHeights.size > 0 ? measuredHeights : undefined,
      }),
    [instance, modelLabelsByHarness, measuredHeights],
  )

  const boundNodes = useMemo<WorkflowGraphNode[]>(
    () =>
      viewModel.nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          selected: selectedNodeId === node.id,
          unavailable,
          onOpenDetail: (nodeId: string) => onOpenDetail?.({ type: 'node', nodeId }),
          onOpenResource: (resource: GraphResource) =>
            onOpenDetail?.({ type: 'resource', resource }),
          onOpenSession,
          onOpenApproval: (nodeId: string) =>
            onOpenDetail?.({ type: 'node', nodeId, focus: 'approval' }),
        },
      })),
    [viewModel, selectedNodeId, unavailable, onOpenDetail, onOpenSession],
  )

  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowGraphNode>(boundNodes)
  const edges = useMemo<Edge[]>(() => viewModel.edges, [viewModel])

  // 轮询合并：坐标与派生字段未变化的节点复用既有对象（抑制整图重渲染）
  useEffect(() => {
    setNodes((previous) => mergeGraphNodes(previous, boundNodes))
  }, [boundNodes, setNodes])

  // 测量校正：仅「节点集合 + 量化高度」签名变化时更新高度并触发二次布局
  const handleNodesChange = useCallback(
    (changes: NodeChange<WorkflowGraphNode>[]) => {
      onNodesChange(changes)
      let next: Map<string, number> | null = null
      for (const change of changes) {
        if (change.type !== 'dimensions' || !change.dimensions) continue
        const height = Math.round(change.dimensions.height)
        if (!Number.isFinite(height) || height <= 0) continue
        if (measuredRef.current.get(change.id) === height) continue
        next = next ?? new Map(measuredRef.current)
        next.set(change.id, height)
      }
      if (!next) return
      const signature = layoutSignature([...next].map(([id, height]) => ({ id, height })))
      if (!shouldRelayout(signatureRef.current, signature)) return
      signatureRef.current = signature
      measuredRef.current = next
      setMeasuredHeights(next)
      logger.debug({ nodeCount: next.size, reason: 'measure' }, 'graph.layout.relayout')
    },
    [onNodesChange],
  )

  // ---- 自动定位执行中节点（PRD 功能点 7）----
  const flowRef = useRef<ReactFlowInstance<WorkflowGraphNode, Edge> | null>(null)
  const [rfReady, setRfReady] = useState(false)
  // 节点列表用 ref 读取：5s 轮询每轮重建节点对象，若进入依赖会导致反复 fitView（抖动）
  const nodesRef = useRef(boundNodes)
  useEffect(() => {
    nodesRef.current = nodes
  }, [nodes])
  const firstFocusRef = useRef(true)
  const activeIds = useMemo(
    () =>
      viewModel.nodes
        .filter((node) => node.data.status === 'RUNNING' || node.data.status === 'REWORK')
        .map((node) => node.id),
    [viewModel],
  )
  // 仅「执行中节点集合」变化才重新定位（防抖动：手动平移/缩放期间不被打断）
  const activeKey = activeIds.join(',')

  useEffect(() => {
    if (!rfReady || !flowRef.current) return
    if (activeIds.length === 0) return
    const windowIds = pickFocusWindow(nodesRef.current, activeIds)
    if (windowIds.length === 0) return
    const raf = requestAnimationFrame(() => {
      flowRef.current?.fitView({
        nodes: windowIds.map((id) => ({ id })),
        padding: 0.2,
        // 少节点时不得放大超过阅读上限（1x）：显式传 maxZoom 覆盖 React Flow 默认 2x
        maxZoom: 1,
        // 首屏直接定位避免动画闪烁，执行中切换保留 300ms 平滑过渡
        duration: firstFocusRef.current ? 0 : 300,
      })
      firstFocusRef.current = false
    })
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖仅执行中集合，节点对象变化不触发（D9）
  }, [rfReady, activeKey])

  const handleInit = useCallback((instance: ReactFlowInstance<WorkflowGraphNode, Edge>) => {
    flowRef.current = instance
    setRfReady(true)
  }, [])

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      onOpenDetail?.({ type: 'node', nodeId: node.id })
    },
    [onOpenDetail],
  )

  const handleFitView = useCallback(() => {
    flowRef.current?.fitView({ padding: 0.2, maxZoom: 1, duration: 300 })
  }, [])

  const handleFocusActive = useCallback(() => {
    const flow = flowRef.current
    if (!flow) return
    const windowIds = pickFocusWindow(nodesRef.current, activeIds)
    if (windowIds.length === 0) return
    flow.fitView({ nodes: windowIds.map((id) => ({ id })), padding: 0.2, maxZoom: 1, duration: 300 })
    logger.debug(
      { activeCount: activeIds.length, windowSize: windowIds.length },
      'graph.focus.active',
    )
  }, [activeIds])

  const stageBands = useMemo(
    () =>
      computeStageBands(
        nodes.map((node) => ({
          id: node.id,
          stage: node.data.stage,
          position: node.position,
          width: GRAPH_NODE_WIDTH,
          height: node.measured?.height ?? DEFAULT_CHROME_HEIGHT,
        })),
      ).bands,
    [nodes],
  )

  return (
    <div className="flex h-full min-h-[480px] w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border">
      {/* 画布 chrome：实例资源栏与工具条在正常文档流中独立占位，不覆盖首节点 */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-background px-2 py-1">
        {viewModel.instanceResources.length > 0 && (
          <div
            data-testid="instance-resource-row"
            className="flex min-w-0 flex-wrap items-center gap-1"
          >
            <span className="shrink-0 text-xs text-muted-foreground">实例资源</span>
            <ResourceChips
              resources={viewModel.instanceResources}
              onOpen={(resource) => onOpenDetail?.({ type: 'resource', resource })}
            />
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            onClick={handleFitView}
            title="适配视图"
            data-testid="graph-fit-view"
          >
            <Maximize2 className="size-3" />
            适配视图
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={handleFocusActive}
            disabled={activeIds.length === 0}
            title={activeIds.length === 0 ? '当前没有执行中的节点' : '定位执行中节点'}
            data-testid="graph-focus-active"
          >
            <Crosshair className="size-3" />
            定位执行中节点
          </Button>
        </div>
      </div>

      <div className="min-h-0 min-w-0 flex-1">
        <ReactFlow<WorkflowGraphNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={handleNodesChange}
          onNodeClick={handleNodeClick}
          onInit={handleInit}
          nodesDraggable={false}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          minZoom={0.2}
          attributionPosition="bottom-center"
          className="h-full w-full bg-background"
        >
          <StageBands bands={stageBands} />
          <Background
            variant={BackgroundVariant.Dots}
            gap={18}
            size={1.25}
            color="var(--color-border)"
          />
          <Controls className="!border-border !bg-card !text-foreground !shadow-sm [&>button]:!border-border [&>button]:!bg-card [&>button]:!fill-foreground hover:[&>button]:!bg-accent" />
          <MiniMap
            pannable
            zoomable
            className="!border-border !bg-card"
            nodeColor={(node) => {
              const data = (node as WorkflowGraphNode).data
              return data?.status
                ? nodeStatusColorVar(data.status, data.type)
                : 'var(--color-graph-edge)'
            }}
            maskColor="color-mix(in oklch, var(--color-background) 70%, transparent)"
          />
        </ReactFlow>
      </div>
    </div>
  )
}
