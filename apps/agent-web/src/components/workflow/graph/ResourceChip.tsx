import { ClipboardList, GitPullRequest, MessageSquareText, Plus } from 'lucide-react'
import type { GraphResource } from './graph-layout'

const KIND_ICON = {
  blackboard: ClipboardList,
  pr: GitPullRequest,
  prompt: MessageSquareText,
} as const

const KIND_LABEL = {
  blackboard: '黑板',
  pr: 'PR',
  prompt: '追加提示词',
} as const

interface ResourceChipProps {
  resource: GraphResource
  onOpen?: (resource: GraphResource) => void
}

/** 资源小卡片：类型图标 + 标题最多 2 行截断，限宽保证 320px 卡片内两列不溢出 */
export default function ResourceChip({ resource, onOpen }: ResourceChipProps) {
  const Icon = KIND_ICON[resource.kind]
  return (
    <button
      type="button"
      data-testid={`resource-chip-${resource.kind}`}
      title={`${KIND_LABEL[resource.kind]}：${resource.title}`}
      className="nodrag flex max-w-36 min-w-0 items-center gap-1 rounded border bg-background/80 px-1.5 py-0.5 text-left text-xs text-foreground transition-colors hover:bg-muted"
      onClick={(event) => {
        event.stopPropagation()
        onOpen?.(resource)
      }}
    >
      <Icon className="size-3 shrink-0 text-muted-foreground" />
      <span className="line-clamp-2 min-w-0 break-all text-left leading-tight">{resource.title}</span>
      {resource.checkRunUrl && (
        <span className="shrink-0 rounded bg-success/15 px-1 text-xs text-success-text">检查项</span>
      )}
    </button>
  )
}

interface ResourceChipsProps {
  resources: GraphResource[]
  moreResources?: number
  onOpen?: (resource: GraphResource) => void
  /** 「+N」折叠入口：打开节点详情抽屉的资源列表区 */
  onOpenMore?: () => void
}

/**
 * 资源行：换行布局 + 最多 2 个可见小卡片 + 「+N」折叠入口。
 * 禁用「单行 + 隐藏溢出」，计数入口与条目同层渲染、始终可见可点（不静默裁切）。
 */
export function ResourceChips({
  resources,
  moreResources = 0,
  onOpen,
  onOpenMore,
}: ResourceChipsProps) {
  if (resources.length === 0 && moreResources === 0) return null
  return (
    <div data-testid="resource-row" className="flex min-w-0 flex-wrap items-center gap-1">
      {resources.map((resource) => (
        <ResourceChip key={resource.id} resource={resource} onOpen={onOpen} />
      ))}
      {moreResources > 0 && (
        <button
          type="button"
          data-testid="resource-more"
          aria-label="查看全部产物"
          title="查看全部产物"
          className="nodrag inline-flex shrink-0 items-center gap-0.5 rounded border bg-background/80 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground hover:bg-muted"
          onClick={(event) => {
            event.stopPropagation()
            onOpenMore?.()
          }}
        >
          <Plus className="size-3" />
          {moreResources}
        </button>
      )}
    </div>
  )
}
