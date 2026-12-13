import { memo } from 'react'
import { ViewportPortal } from '@xyflow/react'
import type { GraphStageBand } from './graph-stages'

interface StageBandsProps {
  bands: GraphStageBand[]
}

/**
 * 阶段带叠加层（提案 §5.6）：
 * - 渲染在 `ViewportPortal`（随平移/缩放同步），绝对定位于流坐标；
 * - `pointer-events-none` + 负 `z-index` 保证位于节点卡片与连线之下，不拦截点击、不冲淡卡片底色；
 * - 不参与 dagre 布局，不改变节点坐标；无阶段数据时不渲染。
 */
function StageBands({ bands }: StageBandsProps) {
  if (bands.length === 0) return null
  return (
    <ViewportPortal>
      {bands.map((band) => (
        <div
          key={band.stage}
          data-testid={`stage-band-${band.stage}`}
          aria-hidden
          className="pointer-events-none absolute rounded-xl border border-border/50 bg-muted/40"
          style={{
            transform: `translate(${band.x}px, ${band.y}px)`,
            width: band.width,
            height: band.height,
            zIndex: -1,
          }}
        >
          <span className="pointer-events-none absolute left-2 top-1.5 rounded bg-background/70 px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
            {band.stage}
          </span>
        </div>
      ))}
    </ViewportPortal>
  )
}

export default memo(StageBands)
