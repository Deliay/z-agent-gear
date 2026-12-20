import type { WorkflowIsolationPreference } from '@/graphql/workflow'
import { cn } from '@/lib/utils'

const ISOLATION_PREFERENCE_OPTIONS: Array<{
  value: WorkflowIsolationPreference
  label: string
  description: string
}> = [
  {
    value: 'SUB_WORKER_PREFERRED',
    label: '子工作隔离模式优先',
    description:
      '实例化时自动检查控制器能力：支持子工作隔离则使用子工作隔离模式，否则使用普通共享模式。',
  },
  {
    value: 'SHARED',
    label: '普通共享模式',
    description: '实例化时始终使用普通共享模式，即使控制器支持子工作隔离也不启用隔离。',
  },
]

interface IsolationPreferenceFieldProps {
  value: WorkflowIsolationPreference
  onChange: (value: WorkflowIsolationPreference) => void
  disabled?: boolean
  name?: string
}

/** 已配置工作流「优先执行模式」单选项（新建/编辑/项目配置共用） */
export default function IsolationPreferenceField({
  value,
  onChange,
  disabled = false,
  name = 'configured-isolation-preference',
}: IsolationPreferenceFieldProps) {
  return (
    <fieldset
      data-testid="configured-isolation-preference"
      className="min-w-0 rounded-md border border-border p-3"
      disabled={disabled}
    >
      <legend className="px-1 text-sm font-medium text-card-foreground">优先执行模式</legend>
      <div role="radiogroup" aria-label="优先执行模式" className="space-y-2">
        {ISOLATION_PREFERENCE_OPTIONS.map((option) => {
          const checked = value === option.value
          return (
            <label
              key={option.value}
              className={cn(
                'flex min-w-0 items-start gap-2 rounded-md border p-2.5 text-sm text-card-foreground transition-colors',
                checked ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-accent/40',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                aria-label={option.label}
                data-testid={`configured-isolation-preference-${option.value.toLowerCase()}`}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
                checked={checked}
                disabled={disabled}
                onChange={() => onChange(option.value)}
              />
              <span className="min-w-0">
                <span className="block font-medium break-words">{option.label}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground break-words">
                  {option.description}
                </span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
