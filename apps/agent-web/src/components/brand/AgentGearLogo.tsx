import { cn } from '@/lib/utils'

export interface AgentGearLogoProps {
  /** 图标像素尺寸，默认 24 */
  size?: number
  /** 是否显示文字标 */
  showWordmark?: boolean
  className?: string
}

/** 外圈八齿角度 */
const TEETH = Array.from({ length: 8 }, (_, i) => i * 45)

/** Agent Gear 几何品牌徽标：精密八齿环 + 蔚蓝核心节点菱形（1.75 描边，currentColor 自适应） */
export function AgentGearLogo({ size = 24, showWordmark = false, className }: AgentGearLogoProps) {
  return (
    <span
      data-testid="agent-gear-logo"
      className={cn('inline-flex items-center gap-2 text-foreground', className)}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={showWordmark ? true : undefined}
        role={showWordmark ? undefined : 'img'}
        aria-label={showWordmark ? undefined : 'Agent Gear'}
      >
        <circle cx="12" cy="12" r="6.5" />
        {TEETH.map((deg) => (
          <line
            key={deg}
            x1="12"
            y1="2.5"
            x2="12"
            y2="5.5"
            transform={`rotate(${deg} 12 12)`}
          />
        ))}
        <path
          data-testid="agent-gear-core"
          d="M12 9.2 14.8 12 12 14.8 9.2 12Z"
          className="fill-primary stroke-primary"
          strokeWidth={1.25}
        />
      </svg>
      {showWordmark ? (
        <span className="text-sm font-semibold tracking-tight">Agent Gear</span>
      ) : null}
    </span>
  )
}
