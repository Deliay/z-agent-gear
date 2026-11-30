import * as React from "react"
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

import { cn } from "@/lib/utils"

/** 全局 Provider：默认 200ms 延迟（规范 §8.1） */
function TooltipProvider({ delay = 200, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider delay={delay} {...props} />
}

export interface TooltipProps {
  /** 提示内容 */
  content: React.ReactNode
  /** 可选快捷键，渲染为 <kbd> */
  shortcut?: string
  side?: "top" | "right" | "bottom" | "left"
  /** 触发元素（必须可接收 ref / props 的单一元素） */
  children: React.ReactElement
  className?: string
}

function Tooltip({ content, shortcut, side = "right", children, className }: TooltipProps) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger render={children} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side={side} sideOffset={6} className="z-50">
          <TooltipPrimitive.Popup
            data-slot="tooltip-content"
            className={cn(
              "flex items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md",
              className
            )}
          >
            {content}
            {shortcut ? (
              <kbd className="rounded-sm border border-border bg-muted px-1 font-mono text-xs text-muted-foreground">
                {shortcut}
              </kbd>
            ) : null}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

export { Tooltip, TooltipProvider }
