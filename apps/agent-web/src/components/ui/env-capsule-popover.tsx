import { ChevronDown, Server } from "lucide-react"

import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export interface EnvInfoRowsProps {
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

export interface EnvCapsulePopoverProps extends EnvInfoRowsProps {
  /** 紧凑图标触发（中档顶栏）；默认 false 保留完整胶囊 */
  iconOnly?: boolean
  /** 可选自定义触发器 testid；默认 env-capsule-trigger */
  triggerTestId?: string
}

function formatCreatedAt(createdAt: string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return createdAt
  return date.toLocaleString()
}

function Row({ label, value, tabular = false }: { label: string; value: string; tabular?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "break-all font-mono text-xs text-foreground",
          tabular && "tabular-nums",
        )}
      >
        {value}
      </dd>
    </div>
  )
}

/** 工作流/会话共用的环境信息字段行（控制器/主机、工作目录、Worktree、分支、Harness、创建时间） */
export function EnvInfoRows({
  hostName,
  branch,
  cwd,
  cwdLabel = '运行目录',
  worktreePath,
  harnessType,
  createdAt,
  className,
}: EnvInfoRowsProps) {
  return (
    <dl className={cn("flex min-w-0 flex-col gap-2.5", className)} data-testid="env-capsule-content">
      <Row label="主机" value={hostName} />
      {cwd ? <Row label={cwdLabel} value={cwd} /> : null}
      {worktreePath ? <Row label="Worktree" value={worktreePath} /> : null}
      {branch ? <Row label="分支" value={branch} /> : null}
      {harnessType ? <Row label="Harness" value={harnessType} /> : null}
      {createdAt ? <Row label="创建时间" value={formatCreatedAt(createdAt)} tabular /> : null}
    </dl>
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
  iconOnly = false,
  triggerTestId = 'env-capsule-trigger',
}: EnvCapsulePopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={triggerTestId}
          data-variant={iconOnly ? 'compact' : undefined}
          aria-label={iconOnly ? '环境信息' : undefined}
          title={iconOnly ? `环境信息：${hostName}` : undefined}
          className={cn(
            iconOnly
              ? "inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted/50 text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
              : "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 text-xs text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
            className
          )}
        >
          <Server className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          {!iconOnly && <span className="truncate">{hostName}</span>}
          {!iconOnly && branch ? <span className="truncate font-mono text-muted-foreground">{branch}</span> : null}
          {!iconOnly && <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-3">
        <EnvInfoRows
          hostName={hostName}
          branch={branch}
          cwd={cwd}
          cwdLabel={cwdLabel}
          worktreePath={worktreePath}
          harnessType={harnessType}
          createdAt={createdAt}
        />
      </PopoverContent>
    </Popover>
  )
}

export { EnvCapsulePopover }
