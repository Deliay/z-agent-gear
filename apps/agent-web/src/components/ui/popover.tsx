import * as React from "react"
import { createPortal } from "react-dom"
import { cn } from "@/lib/utils"

interface PopoverContextValue {
  open: boolean
  setOpen: (open: boolean) => void
  triggerRef: React.RefObject<HTMLElement | null>
}

const PopoverContext = React.createContext<PopoverContextValue>({
  open: false,
  setOpen: () => {},
  triggerRef: { current: null },
})

function Popover({
  open: controlledOpen,
  onOpenChange,
  className,
  children,
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  children: React.ReactNode
}) {
  const [internalOpen, setInternalOpen] = React.useState(false)
  const triggerRef = React.useRef<HTMLElement | null>(null)

  const open = controlledOpen ?? internalOpen
  const setOpen = React.useCallback(
    (value: boolean) => {
      setInternalOpen(value)
      onOpenChange?.(value)
    },
    [onOpenChange]
  )

  return (
    <PopoverContext.Provider value={{ open, setOpen, triggerRef }}>
      <div className={cn("relative", className)}>{children}</div>
    </PopoverContext.Provider>
  )
}

function PopoverTrigger({
  asChild,
  children,
}: {
  asChild?: boolean
  children: React.ReactNode
}) {
  const { open, setOpen, triggerRef } = React.useContext(PopoverContext)

  if (asChild && React.isValidElement(children)) {
    // React 19：ref 已作为普通 prop 暴露，禁止再读取 element.ref（会触发弃用告警）
    const childProps = children.props as {
      ref?: React.Ref<HTMLElement>
      onClick?: (event: React.MouseEvent<HTMLElement>) => void
    }
    const childRef = childProps.ref
    const mergeRef = (node: HTMLElement | null) => {
      triggerRef.current = node
      if (!childRef) return
      if (typeof childRef === 'function') childRef(node)
      else if (childRef && typeof childRef === 'object') {
        ;(childRef as React.MutableRefObject<HTMLElement | null>).current = node
      }
    }

    // 先执行调用方 onClick；调用方 preventDefault 后不再执行默认切换，
    // 让「悬停/聚焦已打开」的触发器自行决定点击语义（避免双击翻转误关）。
    const handleClick = (event: React.MouseEvent<HTMLElement>) => {
      childProps.onClick?.(event)
      if (event.defaultPrevented) return
      setOpen(!open)
    }

    return React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
      ref: mergeRef,
      onClick: handleClick,
    })
  }

  return (
    <button ref={triggerRef as React.RefObject<HTMLButtonElement>} onClick={() => setOpen(!open)}>
      {children}
    </button>
  )
}

interface PopoverPosition {
  top: number
  right?: number
  left?: number
  side: "bottom" | "top"
  constrained: boolean
}

function parsePixelValue(value: string | null | undefined): number | null {
  if (!value) return null
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim())
  if (!match) return null
  const parsed = Number.parseFloat(match[1])
  return Number.isFinite(parsed) ? parsed : null
}

function readRootViewportVars(): { heightVar: string; offsetVar: string } {
  try {
    const root = document.documentElement
    const computed = window.getComputedStyle(root)
    return {
      heightVar:
        computed.getPropertyValue("--app-viewport-height").trim() ||
        root.style.getPropertyValue("--app-viewport-height").trim(),
      offsetVar:
        computed.getPropertyValue("--app-viewport-offset-top").trim() ||
        root.style.getPropertyValue("--app-viewport-offset-top").trim(),
    }
  } catch {
    return { heightVar: "", offsetVar: "" }
  }
}

function readEffectiveViewport(): {
  width: number
  height: number
  offsetTop: number
  constrained: boolean
} {
  const width = window.innerWidth
  const layoutHeight = window.innerHeight
  const { heightVar, offsetVar } = readRootViewportVars()
  const parsedHeight = parsePixelValue(heightVar)
  const parsedOffset = parsePixelValue(offsetVar)
  const height = parsedHeight && parsedHeight > 0 ? parsedHeight : layoutHeight
  const offsetTop = parsedOffset && parsedOffset > 0 ? parsedOffset : 0
  return {
    width,
    height,
    offsetTop,
    constrained: Math.abs(height - layoutHeight) > 1 || offsetTop > 0,
  }
}

function PopoverContent({
  className,
  align = "center",
  restoreFocusOnClose = false,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  align?: "start" | "center" | "end"
  /** 关闭后若焦点落到 body 则将焦点归还触发按钮；默认关闭以免抢占消费方自身的焦点管理 */
  restoreFocusOnClose?: boolean
}) {
  const { open, setOpen, triggerRef } = React.useContext(PopoverContext)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const [position, setPosition] = React.useState<PopoverPosition>({
    top: 0,
    side: "bottom",
    constrained: false,
  })

  // 定位必须在浏览器绘制前完成：PopoverContent 通过 portal 渲染到 body，
  // 若用 useEffect 会先以 (0,0) 闪现一帧。
  React.useLayoutEffect(() => {
    if (!open) return

    const updatePosition = () => {
      if (triggerRef.current && contentRef.current) {
        const rect = triggerRef.current.getBoundingClientRect()
        const contentRect = contentRef.current.getBoundingClientRect()
        const viewport = readEffectiveViewport()
        const viewportWidth = viewport.width
        const viewportHeight = viewport.height
        const offsetTop = viewport.offsetTop
        const safeMaxHeight = Math.max(0, viewportHeight - 8)
        const measuredHeight = contentRect.height
        const contentHeight = viewport.constrained
          ? Math.min(measuredHeight, safeMaxHeight)
          : measuredHeight
        const minTop = offsetTop + 4
        const maxBottom = offsetTop + viewportHeight - 4

        let top = rect.bottom + 4
        let left = rect.left
        let right: number | undefined
        let side: "bottom" | "top" = "bottom"

        // 如果底部空间不足，显示在上方（data-side 反映实际翻转结果）
        if (top + contentHeight > maxBottom) {
          top = rect.top - contentHeight - 4
          side = "top"
        }

        // 约束在有效视口帧内（含软键盘弹出时的 offsetTop 与收缩高度）
        const maxTop = Math.max(minTop, maxBottom - contentHeight)
        if (top > maxTop) {
          top = maxTop
        }
        if (top < minTop) {
          top = minTop
        }

        if (align === "end") {
          right = viewportWidth - rect.right
          if (right < 4) {
            right = 4
          }
          // 确保不超出左侧
          if (right + contentRect.width > viewportWidth - 4) {
            right = 4
          }
        } else {
          // 确保不超出右侧
          if (left + contentRect.width > viewportWidth - 4) {
            left = viewportWidth - contentRect.width - 4
          }
          // 确保不超出左侧
          if (left < 4) {
            left = 4
          }
        }

        const next: PopoverPosition = {
          top,
          side,
          constrained: viewport.constrained,
          ...(align === "end" ? { right } : { left }),
        }
        setPosition((prev) =>
          prev.top === next.top &&
          prev.side === next.side &&
          prev.constrained === next.constrained &&
          prev.left === next.left &&
          prev.right === next.right
            ? prev
            : next
        )
      }
    }

    updatePosition()
    window.addEventListener("scroll", updatePosition, true)
    window.addEventListener("resize", updatePosition)
    window.addEventListener("orientationchange", updatePosition)
    window.addEventListener("app-viewport-frame-change", updatePosition)
    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== "undefined" && contentRef.current) {
      resizeObserver = new ResizeObserver(() => updatePosition())
      resizeObserver.observe(contentRef.current)
    }

    return () => {
      window.removeEventListener("scroll", updatePosition, true)
      window.removeEventListener("resize", updatePosition)
      window.removeEventListener("orientationchange", updatePosition)
      window.removeEventListener("app-viewport-frame-change", updatePosition)
      resizeObserver?.disconnect()
    }
  }, [open, align, triggerRef])

  const wasOpenRef = React.useRef(false)
  React.useEffect(() => {
    // 可选能力：仅显式启用的消费方在关闭后归还焦点，避免影响依赖 onFocus 打开浮层的既有用法
    if (!restoreFocusOnClose) {
      wasOpenRef.current = open
      return
    }
    if (open) {
      wasOpenRef.current = true
      return
    }
    if (!wasOpenRef.current) return
    wasOpenRef.current = false
    // Esc/点击外部关闭后若焦点落回 body，归还触发按钮，闭合键盘操作链路；
    // 同步恢复覆盖键盘关闭，延迟恢复覆盖真实浏览器点击外部时 mousedown 默认失焦。
    const restoreFocusIfBody = () => {
      const active = document.activeElement
      if (!active || active === document.body || active === document.documentElement) {
        triggerRef.current?.focus()
      }
    }
    restoreFocusIfBody()
    const timer = window.setTimeout(restoreFocusIfBody, 0)
    return () => window.clearTimeout(timer)
  }, [open, restoreFocusOnClose, triggerRef])

  React.useEffect(() => {
    if (!open) return

    const handleClickOutside = (e: Event) => {
      const target = e.target as Node
      // 点击触发器由 PopoverTrigger 自行切换，不能先被「点击外部」关掉再被 click 重新打开
      if (triggerRef.current?.contains(target)) return
      if (contentRef.current && !contentRef.current.contains(target)) {
        setOpen(false)
      }
    }

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }

    // pointerdown 覆盖鼠标与触屏（触屏点按外部也能收起）；mousedown 保留兼容既有交互与测试
    document.addEventListener("pointerdown", handleClickOutside)
    document.addEventListener("mousedown", handleClickOutside)
    document.addEventListener("keydown", handleEscape)
    return () => {
      document.removeEventListener("pointerdown", handleClickOutside)
      document.removeEventListener("mousedown", handleClickOutside)
      document.removeEventListener("keydown", handleEscape)
    }
  }, [open, setOpen, triggerRef])

  if (!open || typeof document === "undefined") return null

  return createPortal(
    <div
      ref={contentRef}
      className={cn(
        "fixed z-50 max-w-[calc(100vw-0.5rem)] rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg",
        className
      )}
      style={{
        top: position.top,
        ...(position.right !== undefined ? { right: position.right } : {}),
        ...(position.left !== undefined ? { left: position.left } : {}),
        ...(position.constrained
          ? { maxHeight: "calc(var(--app-viewport-height) - 8px)", overflowY: "auto" as const }
          : {}),
      }}
      {...props}
      data-side={position.side}
    >
      {children}
    </div>,
    document.body
  )
}

export { Popover, PopoverTrigger, PopoverContent }
