import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center rounded-full border text-xs font-medium tabular-nums transition-colors",
  {
    variants: {
      size: {
        sm: "px-2 py-0.5",
        default: "px-2.5 py-0.5",
      },
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        destructive: "border-transparent bg-destructive text-destructive-foreground",
        outline: "text-foreground border-border",
        primary: "bg-primary/12 text-primary border-primary/25",
        success: "bg-success/12 text-success-text border-success/25",
        warning: "bg-warning/15 text-warning-text border-warning/30",
        info: "bg-info/12 text-info-text border-info/25",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Badge({
  className,
  variant,
  size,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof badgeVariants>) {
  return (
    <div className={cn(badgeVariants({ variant, size }), className)} {...props} />
  )
}

export { Badge, badgeVariants } // eslint-disable-line react-refresh/only-export-components
