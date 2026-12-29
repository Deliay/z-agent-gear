import type { ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export interface ArgvListEditorProps {
  /** argv 行值（不自动 trim，保留项内部空格） */
  value: string[]
  onChange: (value: string[]) => void
  /** 用于 aria-label 前缀，例如「原生终端接管命令」 */
  label: string
  disabled?: boolean
  maxItems?: number
  addLabel?: string
  /** 每行输入框 placeholder，可按行号返回不同提示 */
  placeholder?: string | ((index: number) => string)
  /** 占位符等提示文案插槽 */
  hint?: ReactNode
  emptyHint?: string
  /** 父级校验错误提示 */
  error?: string | null
  idPrefix?: string
  testId?: string
  className?: string
}

const DEFAULT_MAX_ITEMS = 20

/**
 * 可复用的 argv 行编辑器（admin-web 内自建，禁止跨项目 import agent-web）。
 *
 * - 按行维护 argv 字符串数组，支持增删行；
 * - 不自动去掉用户输入内部空格；
 * - 空项 / 达到最大行数时给出提示；
 * - 禁用态同步禁用输入框与增删按钮。
 */
export default function ArgvListEditor({
  value,
  onChange,
  label,
  disabled = false,
  maxItems = DEFAULT_MAX_ITEMS,
  addLabel = '添加命令行',
  placeholder,
  hint,
  emptyHint = '暂未配置命令行',
  error,
  idPrefix,
  testId = 'argv-list-editor',
  className,
}: ArgvListEditorProps) {
  const reachMax = value.length >= maxItems
  const hasEmptyItem = value.some((item) => item.trim().length === 0)

  const update = (index: number, next: string): void => {
    onChange(value.map((item, current) => (current === index ? next : item)))
  }

  const remove = (index: number): void => {
    onChange(value.filter((_, current) => current !== index))
  }

  const add = (): void => {
    if (disabled || reachMax) return
    onChange([...value, ''])
  }

  const placeholderOf = (index: number): string => {
    if (typeof placeholder === 'function') return placeholder(index)
    return placeholder ?? (index === 0 ? '例如：可执行文件路径' : '例如：参数项')
  }

  return (
    <div
      className={cn('min-w-0 space-y-2', className)}
      data-testid={testId}
      data-disabled={disabled ? 'true' : undefined}
      aria-disabled={disabled || undefined}
    >
      {hint ? (
        <div className="min-w-0 break-words text-xs text-muted-foreground">{hint}</div>
      ) : null}

      {value.length === 0 ? (
        <p className="break-words text-xs text-muted-foreground">{emptyHint}</p>
      ) : (
        <ul className="min-w-0 space-y-2">
          {value.map((item, index) => (
            <li
              key={index}
              className="flex min-w-0 items-start gap-2"
              data-testid={`${testId}-item-${index}`}
            >
              <Input
                id={idPrefix ? `${idPrefix}-${index}` : undefined}
                aria-label={`${label} 第 ${index + 1} 项`}
                className="min-w-0 flex-1 font-mono"
                placeholder={placeholderOf(index)}
                value={item}
                disabled={disabled}
                aria-invalid={item.trim().length === 0}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => update(index, event.target.value)}
              />
              <Button
                type="button"
                variant="ghost-danger"
                size="icon-sm"
                className="shrink-0"
                aria-label={`${label} 删除第 ${index + 1} 项`}
                disabled={disabled}
                onClick={() => remove(index)}
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {hasEmptyItem ? (
        <p className="break-words text-xs text-destructive-text">
          第 {value.findIndex((item) => item.trim().length === 0) + 1} 项为空，请填写或删除空行
        </p>
      ) : null}

      {error ? (
        <p className="break-words text-xs text-destructive-text" data-testid={`${testId}-error`}>
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || reachMax}
          onClick={add}
        >
          <Plus className="size-4" />
          {addLabel}
        </Button>
        {reachMax ? (
          <span className="text-xs text-muted-foreground">已达最多 {maxItems} 项</span>
        ) : null}
      </div>
    </div>
  )
}
