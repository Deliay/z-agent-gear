"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

/**
 * 右侧滑出抽屉原子组件（与前台同 API 的独立副本，禁止跨项目 import）。
 *
 * - 桌面端宽度 400–560px（`sm:max-w-[560px]`），移动端 `w-full`；
 * - `Esc` / 遮罩关闭、焦点圈定由 Base UI Dialog 原语保证；
 * - 详情检视类内容（收据、节点详情、历史记录）优先使用 Sheet，避免打断当前上下文。
 */
function Sheet({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-overlay/20 duration-150 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  )
}

type SheetSide = "right" | "left"

function SheetContent({
  className,
  children,
  showCloseButton = true,
  side = "right",
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  side?: SheetSide
}) {
  return (
    <DialogPrimitive.Portal>
      <SheetOverlay />
      <div
        data-slot="sheet-frame"
        className="app-viewport-frame pointer-events-none z-50 flex"
      >
        <DialogPrimitive.Popup
          data-slot="sheet-content"
          aria-modal="true"
          data-side={side}
          className={cn(
            "pointer-events-auto relative flex h-full w-full flex-col gap-4 overflow-y-auto border-border bg-popover px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-xl outline-none duration-200",
            "sm:max-w-[560px] data-open:animate-in data-closed:animate-out",
            side === "right"
              ? "ml-auto border-l data-open:slide-in-from-right data-closed:slide-out-to-right"
              : "mr-auto border-r data-open:slide-in-from-left data-closed:slide-out-to-left",
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <div
              data-slot="sheet-close-anchor"
              className="pointer-events-none sticky top-0 z-20 order-first -mb-4 flex h-0 justify-end"
            >
              <DialogPrimitive.Close
                data-slot="sheet-close"
                render={
                  <Button
                    variant="ghost"
                    className="pointer-events-auto mt-1 -mr-3"
                    size="icon-sm"
                    aria-label="关闭"
                  />
                }
              >
                <XIcon />
              </DialogPrimitive.Close>
            </div>
          )}
        </DialogPrimitive.Popup>
      </div>
    </DialogPrimitive.Portal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 pr-8", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="sheet-title"
      className={cn("font-heading text-base leading-none font-medium", className)}
      {...props}
    />
  )
}

function SheetDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetTitle,
  SheetTrigger,
}
