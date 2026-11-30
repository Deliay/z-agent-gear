import * as React from "react"

import { cn } from "@/lib/utils"

export interface SkeletonProps extends React.ComponentProps<"div"> {
  variant?: "text" | "card" | "list-row"
}

const VARIANT_CLASS = {
  text: "h-4 w-full rounded-sm",
  card: "h-28 w-full rounded-lg",
  "list-row": "h-9 w-full rounded-md",
} as const

function Skeleton({ className, variant = "text", ...props }: SkeletonProps) {
  return (
    <div
      data-slot="skeleton"
      data-variant={variant}
      aria-hidden="true"
      className={cn("animate-pulse bg-muted", VARIANT_CLASS[variant], className)}
      {...props}
    />
  )
}

export { Skeleton }
