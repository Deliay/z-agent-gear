import * as React from "react"

import { cn } from "@/lib/utils"
import { resolveStatus, type StatusDomain } from "@/lib/status-tokens"

export interface StatusDotProps extends React.ComponentProps<"span"> {
  domain: StatusDomain
  status: string | null | undefined
}

/** 状态圆点（h-2 w-2），消费 status-tokens 唯一映射 */
function StatusDot({ domain, status, className, ...props }: StatusDotProps) {
  const s = resolveStatus(domain, status)
  return (
    <span
      data-slot="status-dot"
      data-status={s.key}
      aria-hidden="true"
      className={cn("inline-block h-2 w-2 shrink-0 rounded-full", s.dot, s.animation, className)}
      {...props}
    />
  )
}

export interface StatusBadgeProps extends React.ComponentProps<"span"> {
  domain: StatusDomain
  status: string | null | undefined
  /** 覆盖默认中文文案 */
  label?: string
  size?: "sm" | "default"
  /** 是否显示前置圆点，默认 true */
  showDot?: boolean
}

/** 状态徽标：圆点 + 中文文案，颜色/文案来自 status-tokens */
function StatusBadge({
  domain,
  status,
  label,
  size = "default",
  showDot = true,
  className,
  ...props
}: StatusBadgeProps) {
  const s = resolveStatus(domain, status)
  return (
    <span
      data-slot="status-badge"
      data-status={s.key}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border text-xs font-medium tabular-nums",
        size === "sm" ? "px-2 py-0.5" : "px-2.5 py-0.5",
        s.badge,
        className
      )}
      {...props}
    >
      {showDot ? (
        <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", s.dot, s.animation)} />
      ) : null}
      {label ?? s.label}
    </span>
  )
}

export { StatusBadge, StatusDot }
