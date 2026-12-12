import { GRAPH_NODE_WIDTH } from './graph-layout'

export interface StageBandNode {
  id: string
  stage: string | null | undefined
  position: { x: number; y: number }
  /** 节点渲染宽度（缺省取卡片统一宽度） */
  width?: number
  /** 节点渲染高度（缺省取保守估值） */
  height?: number
}

export interface GraphStageBand {
  stage: string
  x: number
  y: number
  width: number
  height: number
}

export interface GraphStageBands {
  bands: GraphStageBand[]
  /** 组间纵向区间交叉 > 50%：降级为不画带（避免视觉噪音与误导） */
  degraded: boolean
}

export const STAGE_BAND_PADDING = 16
const DEFAULT_NODE_HEIGHT = 140
/** 相邻阶段带纵向区间交叉比例阈值 */
const STAGE_OVERLAP_LIMIT = 0.5

interface Rect {
  top: number
  bottom: number
}

function nodeRect(node: StageBandNode): { left: number; top: number; right: number; bottom: number } {
  const width = node.width ?? GRAPH_NODE_WIDTH
  const height = node.height ?? DEFAULT_NODE_HEIGHT
  return {
    left: node.position.x,
    top: node.position.y,
    right: node.position.x + width,
    bottom: node.position.y + height,
  }
}

function overlapRatio(a: Rect, b: Rect): number {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  if (overlap <= 0) return 0
  const shorter = Math.min(a.bottom - a.top, b.bottom - b.top)
  return shorter > 0 ? overlap / shorter : 0
}

/**
 * 阶段分组（提案 §5.6，纯函数）：
 * - 空字符串/空白 stage 不入组；
 * - 按组内节点最小 y 排序，保证视觉顺序与流程顺序一致；
 * - 阶段带矩形 = 组内节点包围盒外扩 `padding`（默认 16px）；
 * - 仅一个阶段或无阶段数据 → 不画带（避免满屏单带噪音）；
 * - 相邻阶段带纵向区间交叉超过 50% → `degraded=true` 且 `bands=[]`。
 */
export function computeStageBands(
  nodes: StageBandNode[],
  options: { padding?: number } = {},
): GraphStageBands {
  const padding = options.padding ?? STAGE_BAND_PADDING
  const groups = new Map<string, StageBandNode[]>()
  for (const node of nodes) {
    const stage = node.stage?.trim()
    if (!stage) continue
    const list = groups.get(stage)
    if (list) list.push(node)
    else groups.set(stage, [node])
  }

  if (groups.size < 2) return { bands: [], degraded: false }

  const entries = [...groups.entries()]
    .map(([stage, members]) => {
      const rects = members.map(nodeRect)
      return {
        stage,
        top: Math.min(...rects.map((rect) => rect.top)),
        bottom: Math.max(...rects.map((rect) => rect.bottom)),
        left: Math.min(...rects.map((rect) => rect.left)),
        right: Math.max(...rects.map((rect) => rect.right)),
      }
    })
    .sort((a, b) => a.top - b.top || a.left - b.left)

  for (let index = 1; index < entries.length; index += 1) {
    const prev = entries[index - 1]
    const current = entries[index]
    if (overlapRatio(prev, current) > STAGE_OVERLAP_LIMIT) {
      return { bands: [], degraded: true }
    }
  }

  return {
    bands: entries.map((entry) => ({
      stage: entry.stage,
      x: entry.left - padding,
      y: entry.top - padding,
      width: entry.right - entry.left + padding * 2,
      height: entry.bottom - entry.top + padding * 2,
    })),
    degraded: false,
  }
}
