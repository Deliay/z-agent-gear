import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectIcon,
  SelectItem,
  SelectItemText,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

/** 下拉「留空」哨兵值（Select 不接受空字符串） */
export const EMPTY_OPTION_VALUE = '__default__'

export interface AgentOptionFieldProps {
  label: string
  ariaLabel: string
  value: string
  options: { id: string; name: string }[]
  probing: boolean
  disabled: boolean
  onChange: (value: string) => void
}

/**
 * Mode / Model 通用字段：
 * - 有探测选项时渲染下拉 + 「留空（默认）」哨兵；
 * - 无选项时退化为文本输入（留空则由会话内切换）；
 * - `probing` 时展示探测提示。
 * 单节点 Agent 配置、批量工具条、接续映射行共用。
 */
export default function AgentOptionField({
  label,
  ariaLabel,
  value,
  options,
  probing,
  disabled,
  onChange,
}: AgentOptionFieldProps) {
  if (options.length === 0) {
    return (
      <div className="min-w-0 space-y-1.5">
        <Label>{label}</Label>
        <Input
          aria-label={ariaLabel}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="留空则由会话内切换"
          disabled={disabled}
        />
        {probing && <p className="text-xs text-muted-foreground">正在拉起空实例探测可选选项…</p>}
      </div>
    )
  }

  const known = options.some((option) => option.id === value)
  const displayName =
    value === '' ? '留空（默认）' : (options.find((option) => option.id === value)?.name ?? value)
  return (
    <div className="min-w-0 space-y-1.5">
      <Label>{label}</Label>
      <Select
        value={value || EMPTY_OPTION_VALUE}
        onValueChange={(next) => next && onChange(next === EMPTY_OPTION_VALUE ? '' : next)}
      >
        <SelectTrigger aria-label={ariaLabel} disabled={disabled}>
          <SelectValue>{displayName}</SelectValue>
          <SelectIcon />
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={EMPTY_OPTION_VALUE}>
            <SelectItemText>留空（默认）</SelectItemText>
          </SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              <SelectItemText>{option.name}</SelectItemText>
            </SelectItem>
          ))}
          {value && !known && (
            <SelectItem value={value}>
              <SelectItemText>{value}（当前值）</SelectItemText>
            </SelectItem>
          )}
        </SelectPopup>
      </Select>
    </div>
  )
}
