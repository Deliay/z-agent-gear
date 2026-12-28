"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

/**
 * shadcn Sheet 形态的侧边抽屉底座：右侧滑出、全高、遮罩、Esc/遮罩关闭。
 * 与 `dialog.tsx` 同款 Base UI 原语自实现（不引第三方抽屉库）。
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
        "fixed inset-0 isolate z-50 bg-overlay/40 duration-150 backdrop-blur-[2px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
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
          className={cn(
            "pointer-events-auto relative ml-auto flex h-full w-full flex-col gap-4 overflow-y-auto border-l border-border bg-popover px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-xl outline-none duration-200",
            "sm:max-w-md data-open:animate-in data-open:slide-in-from-right data-closed:animate-out data-closed:slide-out-to-right",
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
                render={<Button variant="ghost" className="pointer-events-auto mt-1 -mr-2" size="icon-sm" />}
              >
                <XIcon />
                <span className="sr-only">关闭</span>
              </DialogPrimitive.Close>
            </div>
          )}
        </DialogPrimitive.Popup>
      </div>
    </DialogPrimitive.Portal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1.5 pr-8", className)} {...props} />
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-footer" className={cn("mt-auto flex flex-col gap-2", className)} {...props} />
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
