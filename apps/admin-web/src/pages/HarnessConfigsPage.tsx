import { useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { QueryError } from '@/components/ui/query-error'
import { LoadingSkeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'
import {
  COMPACT_COMMAND_RULE_MESSAGE,
  mapHarnessConfigError,
  validateCompactCommand,
} from '@/lib/harness-config'
import {
  ADMIN_HARNESS_CONFIGS,
  DEFAULT_COMPACT_COMMAND,
  UPSERT_HARNESS_CONFIG,
  type AdminHarnessConfigsData,
  type HarnessConfigSource,
  type UpsertHarnessConfigData,
} from '@/graphql/harness-config'

const SOURCE_LABELS: Record<HarnessConfigSource, string> = {
  BUILTIN: '内置',
  CUSTOM: '自定义',
}

function formatUpdatedAt(updatedAt: string | undefined): string | null {
  if (!updatedAt) return null
  const formatted = formatDateTime(updatedAt)
  return formatted === '-' ? null : formatted
}

/**
 * Harness 配置页：动态渲染「内置 + 自定义」Harness 全集，
 * 逐行编辑「原始上下文压缩指令」并逐行保存（不做整页单保存）。
 */
export default function HarnessConfigsPage() {
  const { data, loading, error, refetch } = useQuery<AdminHarnessConfigsData>(
    ADMIN_HARNESS_CONFIGS,
    { fetchPolicy: 'cache-and-network' },
  )
  const [upsertConfig] = useMutation<UpsertHarnessConfigData>(UPSERT_HARNESS_CONFIG)

  // 逐行草稿：未编辑时回显服务端值（缺失行回落默认 /compact）
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)

  const configs = data?.adminHarnessConfigs ?? []

  const valueOf = (harnessKey: string, serverValue: string): string =>
    drafts[harnessKey] ?? serverValue ?? DEFAULT_COMPACT_COMMAND

  const handleSave = async (harnessKey: string, displayName: string, value: string) => {
    const compactCommand = value.trim()
    if (!validateCompactCommand(compactCommand)) return

    setSavingKey(harnessKey)
    try {
      await upsertConfig({
        variables: { harnessKey, compactCommand },
        refetchQueries: [ADMIN_HARNESS_CONFIGS],
      })
      setDrafts((prev) => ({ ...prev, [harnessKey]: compactCommand }))
      toast.success(`${displayName} 压缩指令已保存`)
    } catch (err) {
      toast.error(mapHarnessConfigError((err as Error).message))
    } finally {
      setSavingKey(null)
    }
  }

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <LoadingSkeleton rows={3} />
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="p-6">
        <QueryError message={error.message} onRetry={() => void refetch()} />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="font-heading text-xl font-semibold text-foreground">Harness 配置</h1>
        <p className="text-sm text-muted-foreground">
          配置各 Harness 的原始上下文压缩指令。工作流节点在返工/复工时若选择「原始会话」并开启压缩，将向该会话发送此指令。
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">压缩指令</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {configs.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无可用 Harness</p>
          ) : (
            configs.map((config) => {
              const value = valueOf(config.harnessKey, config.compactCommand)
              const valid = validateCompactCommand(value)
              const saving = savingKey === config.harnessKey
              const updatedAt = formatUpdatedAt(config.updatedAt)

              return (
                <div key={config.harnessKey} className="space-y-2 rounded-md bg-muted/40 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 break-words text-sm font-medium">
                          {config.displayName}
                        </p>
                        <Badge variant={config.source === 'BUILTIN' ? 'info' : 'outline'}>
                          {SOURCE_LABELS[config.source]}
                        </Badge>
                      </div>
                      <p className="break-all text-xs tabular-nums text-muted-foreground">
                        {config.harnessKey}
                        {updatedAt ? ` · 更新于 ${updatedAt}` : ''}
                      </p>
                      <p className="break-words text-xs text-muted-foreground">
                        {config.displayName} 云电脑恢复原始会话时的压缩指令
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`harness-compact-${config.harnessKey}`}>压缩指令</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id={`harness-compact-${config.harnessKey}`}
                        aria-label={`${config.displayName} 压缩指令`}
                        aria-invalid={!valid}
                        value={value}
                        onChange={(e) =>
                          setDrafts((prev) => ({ ...prev, [config.harnessKey]: e.target.value }))
                        }
                      />
                      <Button
                        size="sm"
                        aria-label={`保存 ${config.displayName}`}
                        disabled={!valid || saving}
                        onClick={() => void handleSave(config.harnessKey, config.displayName, value)}
                      >
                        {saving ? '保存中…' : '保存'}
                      </Button>
                    </div>
                    {!valid && (
                      <p className="text-xs text-destructive-text">{COMPACT_COMMAND_RULE_MESSAGE}</p>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </CardContent>
      </Card>
    </div>
  )
}
