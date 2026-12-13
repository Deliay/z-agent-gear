import { useState } from 'react'
import type { BlackboardEntryData } from '@/graphql/workflow'
import {
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  ListCollapse,
  ListTree,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import MarkdownContent from '@/components/session/MarkdownContent'
import { formatShortDateTime } from '@/lib/format'
import { parseBlackboardKey } from '@/lib/blackboard-key'

interface BlackboardPanelProps {
  blackboard: BlackboardEntryData[]
  trash: BlackboardEntryData[]
  /** 实例节点 id → 节点名映射（由实例页/资源抽屉派生；用于键内缺节点名时反查） */
  nodeNameById?: Record<string, string>
}

function EntryList({
  entries,
  expandedKeys,
  onToggleEntry,
  nodeNameById,
}: {
  entries: BlackboardEntryData[]
  expandedKeys: Set<string>
  onToggleEntry: (key: string) => void
  nodeNameById?: Record<string, string>
}) {
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">暂无内容</p>
  }

  const handleCopy = async (entry: BlackboardEntryData) => {
    try {
      await navigator.clipboard.writeText(entry.value)
      toast.success('已复制正文')
    } catch {
      toast.error('复制失败，请手动选择正文复制')
    }
  }

  return (
    <div className="divide-y divide-border rounded-md border border-border bg-muted/30">
      {entries.map((entry) => {
        const parsed = parseBlackboardKey(entry.key, nodeNameById)
        const expanded = expandedKeys.has(entry.key)
        const updatedAt = formatShortDateTime(entry.updatedAt)
        return (
          <div key={entry.key} className="min-w-0 p-2.5">
            <div className="flex min-w-0 items-start gap-1.5">
              <button
                type="button"
                data-testid={`blackboard-entry-toggle-${entry.key}`}
                aria-expanded={expanded}
                aria-label={`${expanded ? '折叠' : '展开'} ${parsed.title}`}
                title={entry.key}
                onClick={() => onToggleEntry(entry.key)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {expanded ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {parsed.title}
                </span>
                {parsed.nodeLabel && (
                  <span
                    className="max-w-[8rem] shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                    title={parsed.nodeLabel}
                  >
                    {parsed.nodeLabel}
                  </span>
                )}
                {updatedAt && (
                  <span
                    className="shrink-0 text-xs tabular-nums text-muted-foreground"
                    title={entry.updatedAt}
                  >
                    {updatedAt}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={`复制 ${parsed.title} 正文`}
                title="复制正文"
                onClick={() => void handleCopy(entry)}
                className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Copy className="size-3.5" />
              </button>
            </div>
            {expanded && (
              <div className="mt-2 min-w-0 border-t border-border pt-2 text-xs text-muted-foreground">
                <MarkdownContent content={entry.value} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** 可折叠分区卡片：默认折叠，标题内联等宽数量徽标 */
function CollapsibleSection({
  title,
  count,
  icon,
  entries,
  nodeNameById,
}: {
  title: string
  count: number
  icon: React.ReactNode
  entries: BlackboardEntryData[]
  nodeNameById?: Record<string, string>
}) {
  const [open, setOpen] = useState(false)
  // 条目默认全部折叠；以条目键为稳定标识，轮询刷新时展开状态保持不变
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())

  const toggleEntry = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const expandAll = () => setExpandedKeys(new Set(entries.map((entry) => entry.key)))
  const collapseAll = () => setExpandedKeys(new Set())

  return (
    <section className="min-w-0 rounded-lg border border-border bg-card p-3">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 text-left text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={`${title}（${count}）`}
      >
        {open ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
          {count}
        </span>
      </button>
      {open && (
        <div className="mt-2.5 min-w-0 space-y-2 border-t border-border pt-2.5">
          {entries.length > 0 && (
            <div className="flex items-center justify-end gap-1">
              <button
                type="button"
                onClick={expandAll}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ListTree className="size-3" />
                全部展开
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ListCollapse className="size-3" />
                全部折叠
              </button>
            </div>
          )}
          <EntryList
            entries={entries}
            expandedKeys={expandedKeys}
            onToggleEntry={toggleEntry}
            nodeNameById={nodeNameById}
          />
        </div>
      )}
    </section>
  )
}

/** 工作流黑板与垃圾桶面板（条目默认折叠；键解析为可读标题 + 来源节点标签） */
export default function BlackboardPanel({ blackboard, trash, nodeNameById }: BlackboardPanelProps) {
  return (
    <div className="min-w-0 space-y-3">
      <CollapsibleSection
        title="工作流黑板"
        count={blackboard.length}
        icon={<ClipboardList className="size-3.5 shrink-0 text-muted-foreground" />}
        entries={blackboard}
        nodeNameById={nodeNameById}
      />
      <CollapsibleSection
        title="垃圾桶"
        count={trash.length}
        icon={<Trash2 className="size-3.5 shrink-0 text-muted-foreground" />}
        entries={trash}
        nodeNameById={nodeNameById}
      />
    </div>
  )
}
