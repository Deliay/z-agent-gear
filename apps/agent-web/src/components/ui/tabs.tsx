import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"

import { cn } from "@/lib/utils"

type TabsVariant = "underline" | "segmented"
type TabsSize = "sm" | "default"

const TabsVariantContext = React.createContext<{ variant: TabsVariant; size: TabsSize }>({
  variant: "underline",
  size: "default",
})

export interface TabsProps extends TabsPrimitive.Root.Props {
  variant?: TabsVariant
  size?: TabsSize
}

/** 页内二级导航（underline）/ 视图切换（segmented）。受控 value + onValueChange。 */
function Tabs({ className, variant = "underline", size = "default", ...props }: TabsProps) {
  return (
    <TabsVariantContext.Provider value={{ variant, size }}>
      <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col gap-2", className)} {...props} />
    </TabsVariantContext.Provider>
  )
}

function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  const { variant } = React.useContext(TabsVariantContext)
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "inline-flex items-center",
        variant === "underline"
          ? "gap-4 border-b border-border"
          : "gap-0.5 rounded-full bg-muted p-0.5",
        className
      )}
      {...props}
    />
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  const { variant, size } = React.useContext(TabsVariantContext)
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex items-center justify-center gap-1.5 text-muted-foreground outline-none transition-colors select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-[active]:text-foreground",
        size === "sm" ? "h-8 text-xs" : "h-9 text-sm",
        "font-medium",
        variant === "underline"
          ? "-mb-px border-b-2 border-transparent px-1 data-[active]:border-primary"
          : "rounded-full px-3 data-[active]:bg-card data-[active]:shadow-xs",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("outline-none focus-visible:ring-2 focus-visible:ring-ring/50", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
