import { ChevronDown, Server } from "lucide-react"

import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export interface EnvCapsulePopoverProps {
  /** 主机 / 控制器简名 */
  hostName: string
  /** 分支简名 */
  branch?: string | null
  cwd?: string | null
  /** cwd 字段的展示标签；会话运行目录默认「运行目录」，工作流顶栏传工作目录名称时用「工作目录」 */
  cwdLabel?: string
  worktreePath?: string | null
  harnessType?: string | null
  createdAt?: string | null
  className?: string
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-all font-mono text-xs text-foreground">{value}</dd>
    </div>
  )
}

/** SessionHeader / WorkflowTopBar 通用环境胶囊：点击展开 cwd / worktree / Harness / 创建时间 */
function EnvCapsulePopover({
  hostName,
  branch,
  cwd,
  cwdLabel = '运行目录',
  worktreePath,
  harnessType,
  createdAt,
  className,
}: EnvCapsulePopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="env-capsule-trigger"
          className={cn(
            "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 text-xs text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
            className
          )}
        >
          <Server className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="truncate">{hostName}</span>
          {branch ? <span className="truncate font-mono text-muted-foreground">{branch}</span> : null}
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-3">
        <dl className="flex flex-col gap-2.5" data-testid="env-capsule-content">
          <Row label="主机" value={hostName} />
          {cwd ? <Row label={cwdLabel} value={cwd} /> : null}
          {worktreePath ? <Row label="Worktree" value={worktreePath} /> : null}
          {branch ? <Row label="分支" value={branch} /> : null}
          {harnessType ? <Row label="Harness" value={harnessType} /> : null}
          {createdAt ? <Row label="创建时间" value={createdAt} /> : null}
        </dl>
      </PopoverContent>
    </Popover>
  )
}

export { EnvCapsulePopover }
