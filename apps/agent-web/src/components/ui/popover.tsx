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

function PopoverContent({
  className,
  align = "center",
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  align?: "start" | "center" | "end"
}) {
  const { open, setOpen, triggerRef } = React.useContext(PopoverContext)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const [position, setPosition] = React.useState<{
    top: number
    right?: number
    left?: number
    side: "bottom" | "top"
  }>({ top: 0, side: "bottom" })

  // 定位必须在浏览器绘制前完成：PopoverContent 通过 portal 渲染到 body，
  // 若用 useEffect 会先以 (0,0) 闪现一帧。
  React.useLayoutEffect(() => {
    if (!open) return

    const updatePosition = () => {
      if (triggerRef.current && contentRef.current) {
        const rect = triggerRef.current.getBoundingClientRect()
        const contentRect = contentRef.current.getBoundingClientRect()
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight

        let top = rect.bottom + 4
        let left = rect.left
        let right: number | undefined
        let side: "bottom" | "top" = "bottom"

        // 如果底部空间不足，显示在上方（data-side 反映实际翻转结果）
        if (top + contentRect.height > viewportHeight) {
          top = rect.top - contentRect.height - 4
          side = "top"
        }

        // 确保不超出顶部
        if (top < 0) {
          top = 4
        }

        if (align === "end") {
          right = viewportWidth - rect.right
          // 确保不超出左侧
          if (right + contentRect.width > viewportWidth) {
            right = 4
          }
        } else {
          // 确保不超出右侧
          if (left + contentRect.width > viewportWidth) {
            left = viewportWidth - contentRect.width - 4
          }
          // 确保不超出左侧
          if (left < 0) {
            left = 4
          }
        }

        setPosition({
          top,
          side,
          ...(align === "end" ? { right } : { left }),
        })
      }
    }

    updatePosition()
    window.addEventListener("scroll", updatePosition, true)
    window.addEventListener("resize", updatePosition)

    return () => {
      window.removeEventListener("scroll", updatePosition, true)
      window.removeEventListener("resize", updatePosition)
    }
  }, [open, align, triggerRef])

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
