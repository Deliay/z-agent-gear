import { cn } from '@/lib/utils'

export interface AgentGearLogoProps {
  /** 图标像素尺寸，默认 24 */
  size?: number
  /** 是否显示文字标 */
  showWordmark?: boolean
  className?: string
}

/** Agent Gear 品牌徽标图标 */
export function AgentGearLogo({ size = 24, showWordmark = false, className }: AgentGearLogoProps) {
  return (
    <span
      data-testid="agent-gear-logo"
      className={cn('inline-flex items-center gap-2 text-foreground', className)}
    >
      <img
        src="/favicon.png"
        width={size}
        height={size}
        alt={showWordmark ? '' : 'Agent Gear'}
        aria-hidden={showWordmark ? true : undefined}
        draggable={false}
        className="shrink-0 object-contain select-none"
      />
      {showWordmark ? (
        <span className="text-sm font-semibold tracking-tight">Agent Gear</span>
      ) : null}
    </span>
  )
}
