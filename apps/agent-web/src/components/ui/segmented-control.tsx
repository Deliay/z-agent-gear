import * as React from "react"

import { cn } from "@/lib/utils"

export interface SegmentedControlOption<T extends string = string> {
  value: T
  label: React.ReactNode
  disabled?: boolean
  /** 无文字（纯图标）时必填，作为无障碍名称 */
  ariaLabel?: string
}

export interface SegmentedControlProps<T extends string = string> {
  value: T
  onValueChange: (value: T) => void
  options: SegmentedControlOption<T>[]
  size?: "sm" | "default"
  className?: string
  "aria-label"?: string
}

/** 视图切换胶囊（列表/画布、对话/分屏）：radiogroup 语义，方向键切换。 */
function SegmentedControl<T extends string = string>({
  value,
  onValueChange,
  options,
  size = "default",
  className,
  "aria-label": ariaLabel,
}: SegmentedControlProps<T>) {
  const enabled = options.filter((o) => !o.disabled)

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const idx = enabled.findIndex((o) => o.value === value)
    if (idx < 0) return
    let next: number | null = null
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % enabled.length
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (idx - 1 + enabled.length) % enabled.length
    if (next !== null) {
      e.preventDefault()
      onValueChange(enabled[next].value)
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slot="segmented-control"
      onKeyDown={handleKeyDown}
      className={cn("inline-flex items-center gap-0.5 rounded-full bg-muted p-0.5", className)}
    >
      {options.map((option) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.ariaLabel}
            disabled={option.disabled}
            tabIndex={checked ? 0 : -1}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-full px-3 font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
              size === "sm" ? "h-7 text-xs" : "h-8 text-sm",
              checked && "bg-card text-foreground shadow-xs"
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export { SegmentedControl }
